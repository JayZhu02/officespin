import {
  DWClient,
  EventAck,
  TOPIC_ROBOT,
  type DWClientDownStream,
} from "dingtalk-stream";

import {
  type ChatCommandContext,
  type ChatConnectionState,
  type ChatConnectionStatus,
  type ChatMessageHandler,
  type ChatPlatformBot,
} from "./chat-platform.js";
import { redactProcessIdentifier } from "./id-redaction.js";

const DEFAULT_MESSAGE_ID_TTL_MS = 10 * 60 * 1_000;
const DEFAULT_MAX_REMEMBERED_MESSAGE_IDS = 10_000;
const DEFAULT_REPLY_TIMEOUT_MS = 15_000;
const DEFAULT_CONNECTION_STATE_POLL_MS = 1_000;
const DEFAULT_MAX_QUEUED_MESSAGES = 100;
const DEFAULT_BUSY_REPLY_COOLDOWN_MS = 60_000;
const DEFAULT_MAX_BUSY_REPLY_TASKS = 4;
const OVERLOAD_LOG_SUMMARY_INTERVAL_MS = 60_000;
const DEFAULT_FAILURE_REPLY = "这次操作失败了，请稍后再试。";
const DEFAULT_BUSY_REPLY = "当前点歌请求较多，请稍后再试。";

export type DingTalkCommandContext = ChatCommandContext & {
  platform: "dingtalk";
};

export type DingTalkOutboundReply =
  | string
  | {
      kind: "markdown";
      title: string;
      text: string;
    };

export type DingTalkMessageHandler = (
  rawText: string,
  context: DingTalkCommandContext,
) => DingTalkOutboundReply | Promise<DingTalkOutboundReply>;

export type DingTalkConnectionStatus = ChatConnectionStatus;

export type DingTalkConnectionState = ChatConnectionState;

export type DingTalkEventCode =
  | "DINGTALK_CONNECTION_STARTING"
  | "DINGTALK_CONNECTION_CONNECTED"
  | "DINGTALK_CONNECTION_STATE_CONFLICT"
  | "DINGTALK_CONNECTION_INTERRUPTED"
  | "DINGTALK_CONNECTION_RECONNECTING"
  | "DINGTALK_CONNECTION_RECOVERED"
  | "DINGTALK_CONNECTION_START_FAILED"
  | "DINGTALK_CONNECTION_STOP_WARNING"
  | "DINGTALK_CONNECTION_STOPPED"
  | "DINGTALK_MESSAGE_DROPPED_STOPPED"
  | "DINGTALK_MESSAGE_OVERLOAD"
  | "DINGTALK_MESSAGE_OVERLOAD_SUMMARY"
  | "DINGTALK_BUSY_REPLY_FAILED"
  | "DINGTALK_MESSAGE_PROCESS_UNEXPECTED_FAILURE"
  | "DINGTALK_ACK_MISSING_MESSAGE_ID"
  | "DINGTALK_ACK_FAILED"
  | "DINGTALK_MESSAGE_INVALID"
  | "DINGTALK_MESSAGE_DUPLICATE"
  | "DINGTALK_MESSAGE_MISSING_SENDER"
  | "DINGTALK_WEBHOOK_REJECTED"
  | "DINGTALK_MESSAGE_PROCESSING"
  | "DINGTALK_COMMAND_FAILED"
  | "DINGTALK_COMMAND_EMPTY_REPLY"
  | "DINGTALK_REPLY_SENT"
  | "DINGTALK_REPLY_FAILED";

export interface DingTalkLogMetadata {
  readonly [key: string]: unknown;
}

export interface DingTalkBotLogger {
  info(message: string, metadata?: DingTalkLogMetadata): void;
  warn(message: string, metadata?: DingTalkLogMetadata): void;
  error(message: string, metadata?: DingTalkLogMetadata): void;
}

export interface DingTalkStreamClient {
  readonly connected: boolean;
  readonly reconnecting: boolean;
  connect(): Promise<void>;
  disconnect(): void;
  registerCallbackListener(
    topic: string,
    callback: (event: DWClientDownStream) => void,
  ): unknown;
  socketCallBackResponse?(messageId: string, result: unknown): void;
  send(messageId: string, result: unknown): void;
}

export interface DingTalkStreamClientFactoryOptions {
  clientId: string;
  clientSecret: string;
  keepAlive: true;
  debug: boolean;
}

export type DingTalkStreamClientFactory = (
  options: DingTalkStreamClientFactoryOptions,
) => DingTalkStreamClient;

export interface DingTalkBotOptions {
  clientId: string;
  clientSecret: string;
  handler: DingTalkMessageHandler;
  logger?: DingTalkBotLogger;
  debug?: boolean;
  messageIdTtlMs?: number;
  maxRememberedMessageIds?: number;
  replyTimeoutMs?: number;
  failureReply?: string;
  connectionStatePollMs?: number;
  /** Maximum number of commands executing or waiting in the serial business queue. */
  maxQueuedMessages?: number;
  /** Minimum interval between overload replies in the same conversation. */
  busyReplyCooldownMs?: number;
  /** Caps overload webhook work independently from the business queue. */
  maxBusyReplyTasks?: number;
  /** Primarily useful for deterministic tests. */
  fetch?: typeof globalThis.fetch;
  /** Inject an already-created client in tests or an embedding application. */
  client?: DingTalkStreamClient;
  /** Override construction while preserving the production client lifecycle. */
  clientFactory?: DingTalkStreamClientFactory;
  /** Primarily useful for deterministic timestamps and expiry tests. */
  now?: () => number;
}

interface RobotTextMessage {
  msgId: string;
  conversationId: string;
  senderStaffId?: string;
  senderId?: string;
  senderNick?: string;
  sessionWebhook: string;
  text: {
    content: string;
  };
}

interface WebhookResult {
  errcode?: unknown;
}

interface OverloadLogState {
  startedAt: number;
  lastLoggedAt: number;
  totalDrops: number;
  suppressedDrops: number;
}

interface DingTalkConnectionSnapshot {
  connected: boolean;
  reconnecting: boolean;
  hasSdkStateConflict: boolean;
}

const defaultLogger: DingTalkBotLogger = {
  info(message, metadata) {
    writeDefaultLog("info", message, metadata);
  },
  warn(message, metadata) {
    writeDefaultLog("warn", message, metadata);
  },
  error(message, metadata) {
    writeDefaultLog("error", message, metadata);
  },
};

const defaultClientFactory: DingTalkStreamClientFactory = (options) => new DWClient(options);

/**
 * Owns one DingTalk Stream client and serializes all jukebox commands. The SDK
 * is solely responsible for reconnecting; this wrapper only observes its
 * public `connected` and `reconnecting` state.
 *
 * The Stream callback itself only ACKs and enqueues work. It never waits for
 * Spotify or an outbound webhook request.
 */
export class DingTalkBot implements ChatPlatformBot {
  readonly platform = "dingtalk" as const;
  private readonly client: DingTalkStreamClient;
  private readonly handler: DingTalkMessageHandler;
  private readonly logger: DingTalkBotLogger;
  private readonly fetch: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly messageIdTtlMs: number;
  private readonly maxRememberedMessageIds: number;
  private readonly replyTimeoutMs: number;
  private readonly failureReply: string;
  private readonly connectionStatePollMs: number;
  private readonly maxQueuedMessages: number;
  private readonly busyReplyCooldownMs: number;
  private readonly maxBusyReplyTasks: number;
  private readonly baseSensitiveLogValues: readonly string[];
  private readonly seenMessageIds = new Map<string, number>();
  private readonly busyReplyNextAllowedAt = new Map<string, number>();
  private readonly busyReplyTasks = new Set<Promise<void>>();

  private processingTail: Promise<void> = Promise.resolve();
  private connectPromise: Promise<void> | undefined;
  private connectionStateTimer: ReturnType<typeof setInterval> | undefined;
  private acceptingMessages = false;
  private pendingMessages = 0;
  private droppedMessages = 0;
  private overloadLogState: OverloadLogState | undefined;
  private lastConnectionStatus: DingTalkConnectionStatus = "stopped";
  private hasConnected = false;
  private outageStartedAt: number | undefined;
  private interruptionCount = 0;
  private connectionStateConflictActive = false;

  constructor(options: DingTalkBotOptions) {
    if (options.client && options.clientFactory) {
      throw new Error("client and clientFactory cannot both be provided");
    }

    this.handler = options.handler;
    this.logger = options.logger ?? defaultLogger;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.messageIdTtlMs = positiveInteger(
      options.messageIdTtlMs,
      DEFAULT_MESSAGE_ID_TTL_MS,
      "messageIdTtlMs",
    );
    this.maxRememberedMessageIds = positiveInteger(
      options.maxRememberedMessageIds,
      DEFAULT_MAX_REMEMBERED_MESSAGE_IDS,
      "maxRememberedMessageIds",
    );
    this.replyTimeoutMs = positiveInteger(
      options.replyTimeoutMs,
      DEFAULT_REPLY_TIMEOUT_MS,
      "replyTimeoutMs",
    );
    this.connectionStatePollMs = positiveInteger(
      options.connectionStatePollMs,
      DEFAULT_CONNECTION_STATE_POLL_MS,
      "connectionStatePollMs",
    );
    this.maxQueuedMessages = positiveInteger(
      options.maxQueuedMessages,
      DEFAULT_MAX_QUEUED_MESSAGES,
      "maxQueuedMessages",
    );
    this.busyReplyCooldownMs = positiveInteger(
      options.busyReplyCooldownMs,
      DEFAULT_BUSY_REPLY_COOLDOWN_MS,
      "busyReplyCooldownMs",
    );
    this.maxBusyReplyTasks = positiveInteger(
      options.maxBusyReplyTasks,
      DEFAULT_MAX_BUSY_REPLY_TASKS,
      "maxBusyReplyTasks",
    );
    this.failureReply = options.failureReply ?? DEFAULT_FAILURE_REPLY;
    this.baseSensitiveLogValues = [options.clientId, options.clientSecret].filter(
      (value) => value.length > 0,
    );

    const factory = options.clientFactory ?? defaultClientFactory;
    this.client = options.client ?? factory({
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      keepAlive: true,
      debug: options.debug ?? false,
    });
    this.client.registerCallbackListener(TOPIC_ROBOT, this.onRobotMessage);
  }

  get isRunning(): boolean {
    return this.acceptingMessages;
  }

  /** Reads the SDK's live transport state; it is not inferred from start(). */
  get connected(): boolean {
    return this.readConnectionSnapshot().connected;
  }

  /** Reads whether a disconnected SDK currently owns a reconnect attempt/backoff. */
  get reconnecting(): boolean {
    return this.readConnectionSnapshot().reconnecting;
  }

  get queuedMessageCount(): number {
    return this.pendingMessages;
  }

  get connectionStatus(): DingTalkConnectionStatus {
    return this.observeConnectionState();
  }

  get connectionState(): DingTalkConnectionState {
    const snapshot = this.readConnectionSnapshot();
    const status = this.observeConnectionState(snapshot);
    return {
      connected: snapshot.connected,
      reconnecting: snapshot.reconnecting,
      queuedMessages: this.pendingMessages,
      droppedMessages: this.droppedMessages,
      status,
    };
  }

  async start(): Promise<void> {
    if (this.acceptingMessages) {
      await this.connectPromise;
      return;
    }

    this.acceptingMessages = true;
    this.hasConnected = false;
    this.outageStartedAt = undefined;
    this.interruptionCount = 0;
    this.connectionStateConflictActive = false;
    this.lastConnectionStatus = "connecting";
    this.safeLog(
      "info",
      "DINGTALK_CONNECTION_STARTING",
      "正在启动 Stream 连接",
    );

    const connecting = Promise.resolve()
      .then(() => this.client.connect())
      .then(() => {
        if (!this.acceptingMessages) {
          this.client.disconnect();
          return;
        }
        this.observeConnectionState();
      })
      .catch((error: unknown) => {
        this.acceptingMessages = false;
        this.stopConnectionStateMonitor();
        this.lastConnectionStatus = "stopped";
        try {
          this.client.disconnect();
        } catch {
          // Preserve the original connection failure.
        }
        this.safeLog(
          "error",
          "DINGTALK_CONNECTION_START_FAILED",
          "Stream 连接启动失败",
          errorMetadata(error),
        );
        throw error;
      })
      .finally(() => {
        if (this.connectPromise === connecting) this.connectPromise = undefined;
      });

    this.connectPromise = connecting;
    this.startConnectionStateMonitor();
    await connecting;
  }

  /** Disconnects first, then waits for commands which were already ACKed. */
  async stop(): Promise<void> {
    const wasActive = this.acceptingMessages || this.connectPromise !== undefined;
    this.acceptingMessages = false;
    this.stopConnectionStateMonitor();

    if (wasActive) {
      try {
        this.client.disconnect();
      } catch (error) {
        this.safeLog(
          "warn",
          "DINGTALK_CONNECTION_STOP_WARNING",
          "关闭 Stream 连接时出错",
          errorMetadata(error),
        );
      }
    }

    const connecting = this.connectPromise;
    if (connecting) await connecting.catch(() => undefined);
    await this.processingTail;
    if (this.busyReplyTasks.size > 0) {
      await Promise.allSettled([...this.busyReplyTasks]);
    }
    this.seenMessageIds.clear();
    this.busyReplyNextAllowedAt.clear();
    this.overloadLogState = undefined;
    this.lastConnectionStatus = "stopped";
    this.outageStartedAt = undefined;
    this.connectionStateConflictActive = false;

    if (wasActive) {
      this.safeLog("info", "DINGTALK_CONNECTION_STOPPED", "Stream 连接已停止");
    }
  }

  private readonly onRobotMessage = (event: DWClientDownStream): void => {
    // DingTalk retries unacknowledged callbacks. ACK before parsing, deduping,
    // invoking user code, or performing any network I/O.
    this.acknowledge(event);

    const streamMessageId = nonEmptyString(event.headers?.messageId);
    if (!this.acceptingMessages) {
      this.safeLog(
        "warn",
        "DINGTALK_MESSAGE_DROPPED_STOPPED",
        "忽略停止期间收到的消息",
        { streamMessageId },
        compactSensitiveValues(streamMessageId),
      );
      return;
    }

    if (this.pendingMessages >= this.maxQueuedMessages) {
      this.handleOverloadedMessage(event, streamMessageId);
      return;
    }

    this.pendingMessages += 1;
    const process = async (): Promise<void> => {
      try {
        await this.processRobotMessage(event);
      } catch (error) {
        this.safeLog(
          "error",
          "DINGTALK_MESSAGE_PROCESS_UNEXPECTED_FAILURE",
          "处理机器人消息时发生未预期错误",
          {
            streamMessageId,
            ...errorMetadata(error),
          },
          compactSensitiveValues(streamMessageId),
        );
      } finally {
        this.pendingMessages -= 1;
        if (this.pendingMessages === 0) this.finishOverloadLogEpisode();
      }
    };

    // Use the same function on both branches so a defensive prior rejection
    // can never poison the queue or allow later commands to overtake it.
    this.processingTail = this.processingTail.then(process, process);
  };

  private handleOverloadedMessage(
    event: DWClientDownStream,
    streamMessageId: string | undefined,
  ): void {
    this.droppedMessages += 1;

    let message: RobotTextMessage | undefined;
    try {
      message = parseRobotTextMessage(event.data);
    } catch {
      // The callback is already ACKed and intentionally excluded from the
      // business queue. Malformed overload traffic must not create a second
      // per-message log stream.
    }

    const sensitiveValues = compactSensitiveValues(
      streamMessageId,
      message?.msgId,
      message?.conversationId,
      message?.senderStaffId,
      message?.senderId,
      message?.sessionWebhook,
    );
    this.recordOverloadDrop(streamMessageId, message?.conversationId, sensitiveValues);
    if (message) this.scheduleBusyReply(message, streamMessageId, sensitiveValues);
  }

  private recordOverloadDrop(
    streamMessageId: string | undefined,
    conversationId: string | undefined,
    sensitiveValues: readonly string[],
  ): void {
    const now = this.now();
    const state = this.overloadLogState;
    if (!state) {
      this.overloadLogState = {
        startedAt: now,
        lastLoggedAt: now,
        totalDrops: 1,
        suppressedDrops: 0,
      };
      this.safeLog(
        "warn",
        "DINGTALK_MESSAGE_OVERLOAD",
        "钉钉业务队列已满，开始丢弃新消息",
        {
          streamMessageId,
          conversationId,
          queuedMessages: this.pendingMessages,
          maxQueuedMessages: this.maxQueuedMessages,
          droppedMessages: this.droppedMessages,
        },
        sensitiveValues,
      );
      return;
    }

    state.totalDrops += 1;
    state.suppressedDrops += 1;
    if (now - state.lastLoggedAt < OVERLOAD_LOG_SUMMARY_INTERVAL_MS) return;
    this.logOverloadSummary(false);
  }

  private finishOverloadLogEpisode(): void {
    if (!this.overloadLogState) return;
    this.logOverloadSummary(true);
    this.overloadLogState = undefined;
  }

  private logOverloadSummary(recovered: boolean): void {
    const state = this.overloadLogState;
    if (!state) return;
    if (state.suppressedDrops === 0) return;

    const now = this.now();
    this.safeLog(
      "warn",
      "DINGTALK_MESSAGE_OVERLOAD_SUMMARY",
      recovered ? "钉钉业务队列已恢复接收" : "钉钉业务队列过载汇总",
      {
        recovered,
        queuedMessages: this.pendingMessages,
        maxQueuedMessages: this.maxQueuedMessages,
        droppedMessages: this.droppedMessages,
        droppedInEpisode: state.totalDrops,
        droppedSinceLastLog: state.suppressedDrops,
        overloadDurationMs: Math.max(0, now - state.startedAt),
      },
    );
    state.lastLoggedAt = now;
    state.suppressedDrops = 0;
  }

  private scheduleBusyReply(
    message: RobotTextMessage,
    streamMessageId: string | undefined,
    sensitiveValues: readonly string[],
  ): void {
    const now = this.now();
    for (const [conversationId, nextAllowedAt] of this.busyReplyNextAllowedAt) {
      if (nextAllowedAt <= now) this.busyReplyNextAllowedAt.delete(conversationId);
    }

    const nextAllowedAt = this.busyReplyNextAllowedAt.get(message.conversationId);
    if (nextAllowedAt !== undefined && nextAllowedAt > now) return;
    // Busy notices must not become a second unbounded request queue when many
    // unrelated groups overload the bot at once. The message is already ACKed.
    if (this.busyReplyTasks.size >= this.maxBusyReplyTasks) return;

    let webhook: URL;
    try {
      webhook = validateDingTalkSessionWebhook(message.sessionWebhook);
    } catch {
      return;
    }

    // Reserve the conversation's cooldown before any network work begins, so
    // bursts cannot race multiple busy replies into flight.
    this.busyReplyNextAllowedAt.set(
      message.conversationId,
      now + this.busyReplyCooldownMs,
    );

    const task = this.sendReply(webhook, DEFAULT_BUSY_REPLY, message.senderStaffId)
      .catch((error: unknown) => {
        this.safeLog(
          "warn",
          "DINGTALK_BUSY_REPLY_FAILED",
          "发送钉钉繁忙提示失败",
          {
            streamMessageId,
            conversationId: message.conversationId,
            ...errorMetadata(error),
          },
          sensitiveValues,
        );
      })
      .finally(() => {
        this.busyReplyTasks.delete(task);
      });
    this.busyReplyTasks.add(task);
  }

  private acknowledge(event: DWClientDownStream): void {
    const messageId = nonEmptyString(event.headers?.messageId);
    if (!messageId) {
      this.safeLog(
        "error",
        "DINGTALK_ACK_MISSING_MESSAGE_ID",
        "无法 ACK：Stream 消息缺少 messageId",
      );
      return;
    }

    const acknowledgement = {
      status: EventAck.SUCCESS,
      message: "OK",
    };

    try {
      if (typeof this.client.socketCallBackResponse === "function") {
        this.client.socketCallBackResponse(messageId, acknowledgement);
      } else {
        this.client.send(messageId, acknowledgement);
      }
    } catch (error) {
      this.safeLog(
        "error",
        "DINGTALK_ACK_FAILED",
        "Stream 消息 ACK 失败",
        {
          streamMessageId: messageId,
          ...errorMetadata(error),
        },
        [messageId],
      );
    }
  }

  private async processRobotMessage(event: DWClientDownStream): Promise<void> {
    const streamMessageId = nonEmptyString(event.headers?.messageId);
    let message: RobotTextMessage;
    try {
      message = parseRobotTextMessage(event.data);
    } catch (error) {
      this.safeLog(
        "warn",
        "DINGTALK_MESSAGE_INVALID",
        "忽略格式不合法的机器人消息",
        {
          streamMessageId,
          ...errorMetadata(error),
        },
        compactSensitiveValues(streamMessageId),
      );
      return;
    }

    const messageSensitiveValues = compactSensitiveValues(
      streamMessageId,
      message.msgId,
      message.conversationId,
      message.senderStaffId,
      message.senderId,
      message.sessionWebhook,
    );

    if (!this.claimMessageId(message.msgId)) {
      this.safeLog(
        "info",
        "DINGTALK_MESSAGE_DUPLICATE",
        "忽略重复的机器人消息",
        { msgId: message.msgId },
        messageSensitiveValues,
      );
      return;
    }

    const userId = message.senderStaffId ?? message.senderId;
    if (!userId) {
      this.safeLog(
        "warn",
        "DINGTALK_MESSAGE_MISSING_SENDER",
        "忽略缺少发送者 ID 的机器人消息",
        { msgId: message.msgId },
        messageSensitiveValues,
      );
      return;
    }

    let webhook: URL;
    try {
      webhook = validateDingTalkSessionWebhook(message.sessionWebhook);
    } catch (error) {
      this.safeLog(
        "error",
        "DINGTALK_WEBHOOK_REJECTED",
        "拒绝不安全的 sessionWebhook",
        {
          msgId: message.msgId,
          ...errorMetadata(error),
        },
        messageSensitiveValues,
      );
      return;
    }

    const context: DingTalkCommandContext = {
      platform: "dingtalk",
      userId,
      // Quotas still use userId, but an absent nickname must never turn that
      // private identifier into a display name persisted by the ledger.
      userName: message.senderNick ?? "",
      conversationId: `dingtalk:${message.conversationId}`,
    };

    this.safeLog(
      "info",
      "DINGTALK_MESSAGE_PROCESSING",
      "开始处理机器人消息",
      {
        msgId: message.msgId,
        conversationId: message.conversationId,
        userId,
        queued: this.pendingMessages,
      },
      messageSensitiveValues,
    );

    let reply: DingTalkOutboundReply;
    try {
      reply = await this.handler(message.text.content, context);
    } catch (error) {
      this.safeLog(
        "error",
        "DINGTALK_COMMAND_FAILED",
        "点歌命令处理失败",
        {
          msgId: message.msgId,
          conversationId: message.conversationId,
          userId,
          ...errorMetadata(error),
        },
        messageSensitiveValues,
      );
      reply = this.failureReply;
    }

    const isEmptyReply = typeof reply === "string"
      ? reply.trim().length === 0
      : reply.text.trim().length === 0;
    if (isEmptyReply) {
      this.safeLog(
        "warn",
        "DINGTALK_COMMAND_EMPTY_REPLY",
        "命令处理器未返回可发送的文本",
        { msgId: message.msgId },
        messageSensitiveValues,
      );
      return;
    }

    try {
      await this.sendReply(webhook, reply, message.senderStaffId);
      this.safeLog(
        "info",
        "DINGTALK_REPLY_SENT",
        "机器人回复已发送",
        { msgId: message.msgId },
        messageSensitiveValues,
      );
    } catch (error) {
      this.safeLog(
        "error",
        "DINGTALK_REPLY_FAILED",
        "发送 sessionWebhook 回复失败",
        {
          msgId: message.msgId,
          ...errorMetadata(error),
        },
        messageSensitiveValues,
      );
    }
  }

  private claimMessageId(messageId: string): boolean {
    const now = this.now();
    for (const [knownMessageId, expiresAt] of this.seenMessageIds) {
      if (expiresAt <= now) this.seenMessageIds.delete(knownMessageId);
    }

    const knownUntil = this.seenMessageIds.get(messageId);
    if (knownUntil !== undefined && knownUntil > now) return false;

    this.seenMessageIds.set(messageId, now + this.messageIdTtlMs);
    while (this.seenMessageIds.size > this.maxRememberedMessageIds) {
      const oldestMessageId = this.seenMessageIds.keys().next().value;
      if (oldestMessageId === undefined) break;
      this.seenMessageIds.delete(oldestMessageId);
    }
    return true;
  }

  private async sendReply(
    webhook: URL,
    content: DingTalkOutboundReply,
    senderStaffId?: string,
  ): Promise<void> {
    const payload = typeof content === "string"
      ? {
          msgtype: "text",
          text: { content },
          at: {
            atUserIds: senderStaffId ? [senderStaffId] : [],
            isAtAll: false,
          },
        }
      : {
          msgtype: "markdown",
          markdown: {
            title: content.title.slice(0, 64) || "点歌助手",
            text: senderStaffId
              ? `@${senderStaffId}\n\n${content.text}`
              : content.text,
          },
          at: {
            atUserIds: senderStaffId ? [senderStaffId] : [],
            isAtAll: false,
          },
        };
    const response = await this.fetch(webhook, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.replyTimeoutMs),
    });

    if (!response.ok) {
      throw new Error(`DingTalk webhook returned HTTP ${response.status}`);
    }

    const responseBody = await response.text();
    if (!responseBody.trim()) return;

    let result: WebhookResult;
    try {
      result = JSON.parse(responseBody) as WebhookResult;
    } catch {
      // Some compatible webhook gateways return a non-JSON success body.
      return;
    }

    if (typeof result.errcode === "number" && result.errcode !== 0) {
      // Do not include the remote response body/errmsg in logs.
      throw new Error(`DingTalk webhook returned errcode ${result.errcode}`);
    }
  }

  private startConnectionStateMonitor(): void {
    this.stopConnectionStateMonitor();
    const timer = setInterval(() => {
      this.observeConnectionState();
    }, this.connectionStatePollMs);
    timer.unref?.();
    this.connectionStateTimer = timer;
  }

  private stopConnectionStateMonitor(): void {
    if (this.connectionStateTimer === undefined) return;
    clearInterval(this.connectionStateTimer);
    this.connectionStateTimer = undefined;
  }

  private readConnectionSnapshot(): DingTalkConnectionSnapshot {
    const connected = Boolean(this.client.connected);
    const sdkReconnecting = Boolean(this.client.reconnecting);
    return {
      connected,
      reconnecting: !connected && sdkReconnecting,
      hasSdkStateConflict: connected && sdkReconnecting,
    };
  }

  private deriveConnectionStatus(
    snapshot: DingTalkConnectionSnapshot,
  ): DingTalkConnectionStatus {
    if (!this.acceptingMessages) return "stopped";
    if (snapshot.connected) return "connected";
    if (snapshot.reconnecting) return "reconnecting";
    if (this.connectPromise !== undefined) return "connecting";
    return "disconnected";
  }

  private observeConnectionState(
    snapshot = this.readConnectionSnapshot(),
  ): DingTalkConnectionStatus {
    this.observeConnectionStateConflict(snapshot.hasSdkStateConflict);
    const current = this.deriveConnectionStatus(snapshot);
    const previous = this.lastConnectionStatus;
    if (current === previous) return current;
    this.lastConnectionStatus = current;

    if (current === "connected") {
      if (!this.hasConnected) {
        this.hasConnected = true;
        this.safeLog(
          "info",
          "DINGTALK_CONNECTION_CONNECTED",
          "Stream 连接已建立",
          { connected: true },
        );
      } else if (this.outageStartedAt !== undefined) {
        const outageDurationMs = Math.max(0, this.now() - this.outageStartedAt);
        this.outageStartedAt = undefined;
        this.safeLog(
          "info",
          "DINGTALK_CONNECTION_RECOVERED",
          "Stream 连接已恢复",
          {
            connected: true,
            outageDurationMs,
            interruptionCount: this.interruptionCount,
          },
        );
      }
      return current;
    }

    if (current === "disconnected" || current === "reconnecting") {
      if (this.hasConnected && this.outageStartedAt === undefined) {
        this.outageStartedAt = this.now();
        this.interruptionCount += 1;
        this.safeLog(
          "warn",
          "DINGTALK_CONNECTION_INTERRUPTED",
          "Stream 连接已中断",
          {
            connected: false,
            interruptionCount: this.interruptionCount,
          },
        );
      }

      if (current === "reconnecting") {
        this.safeLog(
          "warn",
          "DINGTALK_CONNECTION_RECONNECTING",
          "Stream SDK 正在重连",
          {
            connected: snapshot.connected,
            reconnecting: true,
            interruptionCount: this.interruptionCount,
          },
        );
      }
    }

    return current;
  }

  private observeConnectionStateConflict(hasConflict: boolean): void {
    if (!hasConflict) {
      this.connectionStateConflictActive = false;
      return;
    }
    if (this.connectionStateConflictActive) return;

    this.connectionStateConflictActive = true;
    this.safeLog(
      "warn",
      "DINGTALK_CONNECTION_STATE_CONFLICT",
      "Stream SDK 报告了冲突的连接状态，已按已连接处理",
      {
        connected: true,
        reconnecting: true,
        effectiveReconnecting: false,
      },
    );
  }

  private safeLog(
    level: keyof DingTalkBotLogger,
    eventCode: DingTalkEventCode,
    message: string,
    metadata?: DingTalkLogMetadata,
    sensitiveValues: readonly string[] = [],
  ): void {
    try {
      const timestamp = new Date(this.now()).toISOString();
      const sanitized = sanitizeLogMetadata(
        {
          ...metadata,
          timestamp,
          eventCode,
        },
        [...this.baseSensitiveLogValues, ...sensitiveValues],
      );
      this.logger[level](message, sanitized);
    } catch {
      // Logging must never prevent ACKs or poison the serial queue.
    }
  }
}

/** Convenience entry point for index.ts and small deployments. */
export async function startDingTalkBot(options: DingTalkBotOptions): Promise<DingTalkBot> {
  const bot = new DingTalkBot(options);
  await bot.start();
  return bot;
}

export function validateDingTalkSessionWebhook(value: string): URL {
  let webhook: URL;
  try {
    webhook = new URL(value);
  } catch {
    throw new Error("sessionWebhook is not a valid URL");
  }

  const hostname = webhook.hostname.toLowerCase();
  const isDingTalkHost = hostname === "dingtalk.com" || hostname.endsWith(".dingtalk.com");
  if (webhook.protocol !== "https:" || !isDingTalkHost) {
    throw new Error("sessionWebhook must use HTTPS on a dingtalk.com host");
  }
  if (webhook.username || webhook.password) {
    throw new Error("sessionWebhook must not contain URL credentials");
  }
  if (webhook.port && webhook.port !== "443") {
    throw new Error("sessionWebhook must use the default HTTPS port");
  }

  return webhook;
}

function parseRobotTextMessage(data: string): RobotTextMessage {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    throw new Error("callback data is not valid JSON");
  }

  if (!isRecord(value)) throw new Error("callback data must be an object");
  if (value.msgtype !== undefined && value.msgtype !== "text") {
    throw new Error("only text messages are supported");
  }

  const text = value.text;
  if (!isRecord(text) || typeof text.content !== "string") {
    throw new Error("callback is missing text.content");
  }

  const msgId = nonEmptyString(value.msgId);
  const conversationId = nonEmptyString(value.conversationId);
  const sessionWebhook = nonEmptyString(value.sessionWebhook);
  if (!msgId) throw new Error("callback is missing msgId");
  if (!conversationId) throw new Error("callback is missing conversationId");
  if (!sessionWebhook) throw new Error("callback is missing sessionWebhook");

  return {
    msgId,
    conversationId,
    sessionWebhook,
    senderStaffId: nonEmptyString(value.senderStaffId),
    senderId: nonEmptyString(value.senderId),
    senderNick: nonEmptyString(value.senderNick),
    text: { content: text.content },
  };
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function errorMetadata(error: unknown): DingTalkLogMetadata {
  if (error instanceof Error) {
    return {
      errorName: error.name,
      errorMessage: error.message,
    };
  }
  return { errorMessage: String(error) };
}

function compactSensitiveValues(...values: Array<string | undefined>): string[] {
  return values.filter((value): value is string => typeof value === "string" && value.length > 0);
}

const IDENTIFIER_KEYS = new Set([
  "connectionid",
  "conversationid",
  "groupid",
  "messageid",
  "msgid",
  "senderid",
  "senderstaffid",
  "streammessageid",
  "userid",
]);
const SECRET_KEY_PATTERN = /authorization|body|clientsecret|response|secret|token|webhook/i;

function sanitizeLogMetadata(
  metadata: DingTalkLogMetadata,
  sensitiveValues: readonly string[],
): DingTalkLogMetadata {
  const seen = new WeakSet<object>();
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    result[key] = sanitizeLogValue(key, value, sensitiveValues, seen);
  }
  return result;
}

function sanitizeLogValue(
  key: string,
  value: unknown,
  sensitiveValues: readonly string[],
  seen: WeakSet<object>,
): unknown {
  const normalizedKey = key.replaceAll("_", "").toLowerCase();
  if (IDENTIFIER_KEYS.has(normalizedKey) && typeof value === "string") {
    return redactProcessIdentifier(value);
  }
  if (SECRET_KEY_PATTERN.test(normalizedKey)) return "[redacted]";

  if (typeof value === "string") return sanitizeLogText(value, sensitiveValues);
  if (
    value === null
    || typeof value === "number"
    || typeof value === "boolean"
    || typeof value === "undefined"
  ) {
    return value;
  }
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue("item", item, sensitiveValues, seen));
  }
  if (typeof value === "object") {
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    const nested: Record<string, unknown> = {};
    for (const [nestedKey, nestedValue] of Object.entries(value)) {
      nested[nestedKey] = sanitizeLogValue(nestedKey, nestedValue, sensitiveValues, seen);
    }
    return nested;
  }
  return String(value);
}

function sanitizeLogText(value: string, sensitiveValues: readonly string[]): string {
  let sanitized = value;
  const uniqueValues = [...new Set(sensitiveValues)].sort((left, right) => right.length - left.length);
  for (const sensitiveValue of uniqueValues) {
    if (!sensitiveValue) continue;
    sanitized = sanitized.split(sensitiveValue).join(redactProcessIdentifier(sensitiveValue));
  }
  return sanitized
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/https?:\/\/[^\s\"'<>]+/gi, "[url-redacted]")
    .replace(
      /\b(access[_-]?token|client[_-]?secret|session[_-]?webhook|token)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]",
    );
}

function writeDefaultLog(
  level: keyof DingTalkBotLogger,
  message: string,
  metadata?: DingTalkLogMetadata,
): void {
  const serialized = JSON.stringify({
    component: "dingtalk",
    level,
    message,
    ...metadata,
  });
  if (level === "info") console.info(serialized);
  else if (level === "warn") console.warn(serialized);
  else console.error(serialized);
}
