import {
  createLarkChannel,
  LoggerLevel,
  type NormalizedMessage,
  type SendInput,
  type SendOptions,
  type SendResult,
  type WSConnectionStatus,
} from "@larksuiteoapi/node-sdk";

import {
  type ChatCommandContext,
  type ChatConnectionState,
  type ChatConnectionStatus,
  type ChatPlatformBot,
} from "./chat-platform.js";
import { redactProcessIdentifier } from "./id-redaction.js";

const DEFAULT_MESSAGE_ID_TTL_MS = 10 * 60 * 1_000;
const DEFAULT_MAX_REMEMBERED_MESSAGE_IDS = 10_000;
const DEFAULT_CONNECTION_STATE_POLL_MS = 1_000;
const DEFAULT_MAX_QUEUED_MESSAGES = 100;
const DEFAULT_BUSY_REPLY_COOLDOWN_MS = 60_000;
const DEFAULT_MAX_BUSY_REPLY_TASKS = 4;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const OVERLOAD_LOG_SUMMARY_INTERVAL_MS = 60_000;
const DEFAULT_FAILURE_REPLY = "这次操作失败了，请稍后再试。";
const DEFAULT_BUSY_REPLY = "当前点歌请求较多，请稍后再试。";

export type FeishuConnectionStatus = ChatConnectionStatus;
export type FeishuConnectionState = ChatConnectionState;
export type FeishuCommandContext = ChatCommandContext & {
  platform: "feishu";
};

export type FeishuMessageHandler = (
  rawText: string,
  context: FeishuCommandContext,
) => string | Promise<string>;

export interface FeishuLogMetadata {
  readonly [key: string]: unknown;
}

export interface FeishuBotLogger {
  info(message: string, metadata?: FeishuLogMetadata): void;
  warn(message: string, metadata?: FeishuLogMetadata): void;
  error(message: string, metadata?: FeishuLogMetadata): void;
}

type FeishuUnsubscribe = () => void;

/**
 * Narrow Channel surface owned by this adapter. Keeping this port small makes
 * connection, event, overload, and reply behavior deterministic in tests.
 */
export interface FeishuChannel {
  connect(): Promise<void>;
  disconnect(): Promise<void> | void;
  /** Force-close an SDK client that failed before Channel marked itself connected. */
  forceDisconnect?(): Promise<void> | void;
  getConnectionStatus(): WSConnectionStatus | undefined;
  on(
    name: "message",
    handler: (message: NormalizedMessage) => void | Promise<void>,
  ): FeishuUnsubscribe;
  on(name: "error", handler: (error: Error) => void): FeishuUnsubscribe;
  on(
    name: "reconnecting" | "reconnected",
    handler: () => void,
  ): FeishuUnsubscribe;
  send(
    to: string,
    input: SendInput,
    options?: SendOptions,
  ): Promise<SendResult>;
}

export interface FeishuChannelFactoryOptions {
  appId: string;
  appSecret: string;
  transport: "websocket";
  handshakeTimeoutMs: number;
  requireMention: boolean;
  dmMode: "open" | "disabled";
}

export type FeishuChannelFactory = (
  options: FeishuChannelFactoryOptions,
) => FeishuChannel;

export interface FeishuBotOptions {
  appId: string;
  appSecret: string;
  handler: FeishuMessageHandler;
  logger?: FeishuBotLogger;
  messageIdTtlMs?: number;
  maxRememberedMessageIds?: number;
  connectionStatePollMs?: number;
  maxQueuedMessages?: number;
  busyReplyCooldownMs?: number;
  maxBusyReplyTasks?: number;
  handshakeTimeoutMs?: number;
  failureReply?: string;
  busyReply?: string;
  /** Require an explicit @mention for group messages. */
  requireMention?: boolean;
  /** Permit direct messages to invoke jukebox commands. */
  allowDirectMessages?: boolean;
  /** Inject an already-created Channel in tests or an embedding application. */
  channel?: FeishuChannel;
  /** Override Channel construction while preserving the production lifecycle. */
  channelFactory?: FeishuChannelFactory;
  /** Primarily useful for deterministic timestamps and expiry tests. */
  now?: () => number;
}

export type FeishuEventCode =
  | "FEISHU_CONNECTION_STARTING"
  | "FEISHU_CONNECTION_CONNECTED"
  | "FEISHU_CONNECTION_INTERRUPTED"
  | "FEISHU_CONNECTION_RECONNECTING"
  | "FEISHU_CONNECTION_RECOVERED"
  | "FEISHU_CONNECTION_DISCONNECTED"
  | "FEISHU_CONNECTION_START_FAILED"
  | "FEISHU_CONNECTION_STOP_WARNING"
  | "FEISHU_CONNECTION_STOPPED"
  | "FEISHU_CHANNEL_ERROR"
  | "FEISHU_MESSAGE_DROPPED_STOPPED"
  | "FEISHU_MESSAGE_INVALID"
  | "FEISHU_MESSAGE_NON_TEXT"
  | "FEISHU_MESSAGE_MENTION_REQUIRED"
  | "FEISHU_MESSAGE_DIRECT_MESSAGES_DISABLED"
  | "FEISHU_MESSAGE_DUPLICATE"
  | "FEISHU_MESSAGE_OVERLOAD"
  | "FEISHU_MESSAGE_OVERLOAD_SUMMARY"
  | "FEISHU_BUSY_REPLY_FAILED"
  | "FEISHU_MESSAGE_PROCESS_UNEXPECTED_FAILURE"
  | "FEISHU_MESSAGE_PROCESSING"
  | "FEISHU_COMMAND_FAILED"
  | "FEISHU_COMMAND_EMPTY_REPLY"
  | "FEISHU_REPLY_SENT"
  | "FEISHU_REPLY_FAILED";

interface OverloadLogState {
  startedAt: number;
  lastLoggedAt: number;
  totalDrops: number;
  suppressedDrops: number;
}

const defaultLogger: FeishuBotLogger = {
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

const defaultChannelFactory: FeishuChannelFactory = (options) => {
  const channel = createLarkChannel({
    appId: options.appId,
    appSecret: options.appSecret,
    transport: options.transport,
    handshakeTimeoutMs: options.handshakeTimeoutMs,
    loggerLevel: LoggerLevel.error,
    source: "office-jukebox",
    policy: {
      requireMention: options.requireMention,
      dmMode: options.dmMode,
      respondToMentionAll: false,
    },
    // The jukebox owns one global bounded queue; an additional per-chat queue
    // would hide the true backlog and allow cross-chat concurrency.
    safety: {
      chatQueue: { enabled: false },
    },
  });
  return Object.assign(channel, {
    forceDisconnect(): void {
      channel.rawWsClient?.close({ force: true });
    },
  });
};

/**
 * Feishu self-built application adapter using the official WebSocket Channel.
 * Event callbacks only validate, deduplicate, and enqueue work, so the SDK can
 * acknowledge inbound events without waiting on Spotify or outbound replies.
 */
export class FeishuBot implements ChatPlatformBot {
  readonly platform = "feishu" as const;

  private readonly channel: FeishuChannel;
  private readonly handler: FeishuMessageHandler;
  private readonly logger: FeishuBotLogger;
  private readonly now: () => number;
  private readonly messageIdTtlMs: number;
  private readonly maxRememberedMessageIds: number;
  private readonly connectionStatePollMs: number;
  private readonly maxQueuedMessages: number;
  private readonly busyReplyCooldownMs: number;
  private readonly maxBusyReplyTasks: number;
  private readonly failureReply: string;
  private readonly busyReply: string;
  private readonly requireMention: boolean;
  private readonly allowDirectMessages: boolean;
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
  private lastConnectionStatus: FeishuConnectionStatus = "stopped";
  private hasConnected = false;
  private outageStartedAt: number | undefined;
  private interruptionCount = 0;

  constructor(options: FeishuBotOptions) {
    if (options.channel && options.channelFactory) {
      throw new Error("channel and channelFactory cannot both be provided");
    }
    if (!options.appId.trim()) throw new Error("appId must not be empty");
    if (!options.appSecret.trim()) throw new Error("appSecret must not be empty");

    this.handler = options.handler;
    this.logger = options.logger ?? defaultLogger;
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
    const handshakeTimeoutMs = positiveInteger(
      options.handshakeTimeoutMs,
      DEFAULT_HANDSHAKE_TIMEOUT_MS,
      "handshakeTimeoutMs",
    );
    this.failureReply = options.failureReply ?? DEFAULT_FAILURE_REPLY;
    this.busyReply = options.busyReply ?? DEFAULT_BUSY_REPLY;
    this.requireMention = options.requireMention ?? true;
    this.allowDirectMessages = options.allowDirectMessages ?? true;
    this.baseSensitiveLogValues = [options.appId, options.appSecret];

    const factory = options.channelFactory ?? defaultChannelFactory;
    this.channel = options.channel ?? factory({
      appId: options.appId,
      appSecret: options.appSecret,
      transport: "websocket",
      handshakeTimeoutMs,
      requireMention: this.requireMention,
      dmMode: this.allowDirectMessages ? "open" : "disabled",
    });

    this.channel.on("message", this.onMessage);
    this.channel.on("reconnecting", this.onReconnecting);
    this.channel.on("reconnected", this.onReconnected);
    this.channel.on("error", this.onChannelError);
  }

  get isRunning(): boolean {
    return this.acceptingMessages;
  }

  get connected(): boolean {
    return this.connectionStatus === "connected";
  }

  get reconnecting(): boolean {
    return this.connectionStatus === "reconnecting";
  }

  get queuedMessageCount(): number {
    return this.pendingMessages;
  }

  get connectionStatus(): FeishuConnectionStatus {
    return this.observeConnectionState();
  }

  get connectionState(): FeishuConnectionState {
    const status = this.observeConnectionState();
    return {
      connected: status === "connected",
      reconnecting: status === "reconnecting",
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
    this.lastConnectionStatus = "connecting";
    this.safeLog(
      "info",
      "FEISHU_CONNECTION_STARTING",
      "正在启动飞书长连接",
    );

    const connecting = Promise.resolve()
      .then(() => this.channel.connect())
      .then(() => {
        if (!this.acceptingMessages) {
          return Promise.resolve(this.channel.disconnect());
        }
        this.observeConnectionState("connected");
      })
      .catch(async (error: unknown) => {
        this.acceptingMessages = false;
        this.stopConnectionStateMonitor();
        this.lastConnectionStatus = "stopped";
        try {
          await disconnectChannel(this.channel);
        } catch {
          // Preserve the original connection failure.
        }
        this.safeLog(
          "error",
          "FEISHU_CONNECTION_START_FAILED",
          "飞书长连接启动失败",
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

  async stop(): Promise<void> {
    const wasActive = this.acceptingMessages || this.connectPromise !== undefined;
    this.acceptingMessages = false;
    this.stopConnectionStateMonitor();

    if (wasActive) {
      try {
        await disconnectChannel(this.channel);
      } catch (error) {
        this.safeLog(
          "warn",
          "FEISHU_CONNECTION_STOP_WARNING",
          "关闭飞书长连接时出错",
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

    if (wasActive) {
      this.safeLog(
        "info",
        "FEISHU_CONNECTION_STOPPED",
        "飞书长连接已停止",
      );
    }
  }

  /** Lifecycle aliases make the adapter convenient in generic integrations. */
  async connect(): Promise<void> {
    await this.start();
  }

  async disconnect(): Promise<void> {
    await this.stop();
  }

  private readonly onMessage = (message: NormalizedMessage): void => {
    const sensitiveValues = messageSensitiveValues(message);

    if (!this.acceptingMessages) {
      this.safeLog(
        "warn",
        "FEISHU_MESSAGE_DROPPED_STOPPED",
        "忽略停止期间收到的飞书消息",
        { messageId: message.messageId },
        sensitiveValues,
      );
      return;
    }

    if (!isValidNormalizedMessage(message)) {
      this.safeLog(
        "warn",
        "FEISHU_MESSAGE_INVALID",
        "忽略格式不合法的飞书消息",
        { messageId: message?.messageId },
        sensitiveValues,
      );
      return;
    }

    if (message.rawContentType !== "text") {
      this.safeLog(
        "info",
        "FEISHU_MESSAGE_NON_TEXT",
        "忽略非文本飞书消息",
        { messageId: message.messageId, contentType: message.rawContentType },
        sensitiveValues,
      );
      return;
    }

    // Channel enforces the same policy in production. This defensive check
    // keeps injected channels and future policy updates equally safe.
    if (message.chatType === "group" && this.requireMention && !message.mentionedBot) {
      this.safeLog(
        "info",
        "FEISHU_MESSAGE_MENTION_REQUIRED",
        "忽略群聊中未提及机器人的消息",
        { messageId: message.messageId, chatId: message.chatId },
        sensitiveValues,
      );
      return;
    }

    if (message.chatType === "p2p" && !this.allowDirectMessages) {
      this.safeLog(
        "info",
        "FEISHU_MESSAGE_DIRECT_MESSAGES_DISABLED",
        "忽略已禁用的飞书私聊消息",
        { messageId: message.messageId, chatId: message.chatId },
        sensitiveValues,
      );
      return;
    }

    if (!this.claimMessageId(message.messageId)) {
      this.safeLog(
        "info",
        "FEISHU_MESSAGE_DUPLICATE",
        "忽略重复的飞书消息",
        { messageId: message.messageId },
        sensitiveValues,
      );
      return;
    }

    if (this.pendingMessages >= this.maxQueuedMessages) {
      this.handleOverloadedMessage(message, sensitiveValues);
      return;
    }

    this.pendingMessages += 1;
    const process = async (): Promise<void> => {
      try {
        await this.processMessage(message, sensitiveValues);
      } catch (error) {
        this.safeLog(
          "error",
          "FEISHU_MESSAGE_PROCESS_UNEXPECTED_FAILURE",
          "处理飞书消息时发生未预期错误",
          {
            messageId: message.messageId,
            ...errorMetadata(error),
          },
          sensitiveValues,
        );
      } finally {
        this.pendingMessages -= 1;
        if (this.pendingMessages === 0) this.finishOverloadLogEpisode();
      }
    };
    this.processingTail = this.processingTail.then(process, process);
  };

  private async processMessage(
    message: NormalizedMessage,
    sensitiveValues: readonly string[],
  ): Promise<void> {
    const context: FeishuCommandContext = {
      platform: "feishu",
      userId: message.senderId,
      userName: message.senderName ?? "",
      conversationId: qualifyFeishuConversationId(message.chatId),
    };

    this.safeLog(
      "info",
      "FEISHU_MESSAGE_PROCESSING",
      "开始处理飞书消息",
      {
        messageId: message.messageId,
        chatId: message.chatId,
        userId: message.senderId,
        queued: this.pendingMessages,
      },
      sensitiveValues,
    );

    let reply: string;
    try {
      reply = await this.handler(message.content.trim(), context);
    } catch (error) {
      this.safeLog(
        "error",
        "FEISHU_COMMAND_FAILED",
        "点歌命令处理失败",
        {
          messageId: message.messageId,
          chatId: message.chatId,
          userId: message.senderId,
          ...errorMetadata(error),
        },
        sensitiveValues,
      );
      reply = this.failureReply;
    }

    if (typeof reply !== "string" || reply.trim().length === 0) {
      this.safeLog(
        "warn",
        "FEISHU_COMMAND_EMPTY_REPLY",
        "命令处理器未返回可发送的文本",
        { messageId: message.messageId },
        sensitiveValues,
      );
      return;
    }

    try {
      await this.sendReply(message, reply);
      this.safeLog(
        "info",
        "FEISHU_REPLY_SENT",
        "飞书机器人回复已发送",
        { messageId: message.messageId },
        sensitiveValues,
      );
    } catch (error) {
      this.safeLog(
        "error",
        "FEISHU_REPLY_FAILED",
        "发送飞书回复失败",
        {
          messageId: message.messageId,
          ...errorMetadata(error),
        },
        sensitiveValues,
      );
    }
  }

  private async sendReply(
    message: Pick<NormalizedMessage, "chatId" | "messageId">,
    text: string,
  ): Promise<void> {
    await this.channel.send(
      message.chatId,
      { text },
      { replyTo: message.messageId },
    );
  }

  private handleOverloadedMessage(
    message: NormalizedMessage,
    sensitiveValues: readonly string[],
  ): void {
    this.droppedMessages += 1;
    this.recordOverloadDrop(message, sensitiveValues);
    this.scheduleBusyReply(message, sensitiveValues);
  }

  private recordOverloadDrop(
    message: NormalizedMessage,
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
        "FEISHU_MESSAGE_OVERLOAD",
        "飞书业务队列已满，开始丢弃新消息",
        {
          messageId: message.messageId,
          chatId: message.chatId,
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
    if (now - state.lastLoggedAt >= OVERLOAD_LOG_SUMMARY_INTERVAL_MS) {
      this.logOverloadSummary(false);
    }
  }

  private finishOverloadLogEpisode(): void {
    if (!this.overloadLogState) return;
    this.logOverloadSummary(true);
    this.overloadLogState = undefined;
  }

  private logOverloadSummary(recovered: boolean): void {
    const state = this.overloadLogState;
    if (!state || state.suppressedDrops === 0) return;
    const now = this.now();
    this.safeLog(
      "warn",
      "FEISHU_MESSAGE_OVERLOAD_SUMMARY",
      recovered ? "飞书业务队列已恢复接收" : "飞书业务队列过载汇总",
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
    message: NormalizedMessage,
    sensitiveValues: readonly string[],
  ): void {
    const now = this.now();
    for (const [chatId, nextAllowedAt] of this.busyReplyNextAllowedAt) {
      if (nextAllowedAt <= now) this.busyReplyNextAllowedAt.delete(chatId);
    }

    const nextAllowedAt = this.busyReplyNextAllowedAt.get(message.chatId);
    if (nextAllowedAt !== undefined && nextAllowedAt > now) return;
    if (this.busyReplyTasks.size >= this.maxBusyReplyTasks) return;

    this.busyReplyNextAllowedAt.set(
      message.chatId,
      now + this.busyReplyCooldownMs,
    );
    const task = this.sendReply(message, this.busyReply)
      .catch((error: unknown) => {
        this.safeLog(
          "warn",
          "FEISHU_BUSY_REPLY_FAILED",
          "发送飞书繁忙提示失败",
          {
            messageId: message.messageId,
            chatId: message.chatId,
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

  private readonly onReconnecting = (): void => {
    if (!this.acceptingMessages) return;
    this.observeConnectionState("reconnecting");
  };

  private readonly onReconnected = (): void => {
    if (!this.acceptingMessages) return;
    this.observeConnectionState("connected");
  };

  private readonly onChannelError = (error: Error): void => {
    this.safeLog(
      "error",
      "FEISHU_CHANNEL_ERROR",
      "飞书 Channel 报告错误",
      errorMetadata(error),
    );
    if (this.acceptingMessages) this.observeConnectionState();
  };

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

  private readSdkConnectionStatus(): FeishuConnectionStatus | undefined {
    try {
      const snapshot = this.channel.getConnectionStatus();
      if (!snapshot) return undefined;
      switch (snapshot.state) {
        case "connecting":
          return "connecting";
        case "connected":
          return "connected";
        case "reconnecting":
          return "reconnecting";
        case "idle":
        case "failed":
          return "disconnected";
      }
    } catch {
      return undefined;
    }
  }

  private deriveConnectionStatus(
    hint?: FeishuConnectionStatus,
  ): FeishuConnectionStatus {
    if (!this.acceptingMessages) return "stopped";
    if (hint === "connected") return "connected";
    const sdkStatus = this.readSdkConnectionStatus();
    if (sdkStatus === "connected" || sdkStatus === "reconnecting") return sdkStatus;
    if (hint === "reconnecting") return hint;
    if (this.connectPromise !== undefined || sdkStatus === "connecting") return "connecting";
    return sdkStatus ?? hint ?? this.lastConnectionStatus;
  }

  private observeConnectionState(
    hint?: FeishuConnectionStatus,
  ): FeishuConnectionStatus {
    const current = this.deriveConnectionStatus(hint);
    const previous = this.lastConnectionStatus;
    if (current === previous) return current;
    this.lastConnectionStatus = current;

    if (current === "connected") {
      if (!this.hasConnected) {
        this.hasConnected = true;
        this.safeLog(
          "info",
          "FEISHU_CONNECTION_CONNECTED",
          "飞书长连接已建立",
          { connected: true },
        );
      } else if (this.outageStartedAt !== undefined) {
        const outageDurationMs = Math.max(0, this.now() - this.outageStartedAt);
        this.outageStartedAt = undefined;
        this.safeLog(
          "info",
          "FEISHU_CONNECTION_RECOVERED",
          "飞书长连接已恢复",
          {
            connected: true,
            outageDurationMs,
            interruptionCount: this.interruptionCount,
          },
        );
      }
      return current;
    }

    if (current === "reconnecting" || current === "disconnected") {
      if (this.hasConnected && this.outageStartedAt === undefined) {
        this.outageStartedAt = this.now();
        this.interruptionCount += 1;
        this.safeLog(
          "warn",
          "FEISHU_CONNECTION_INTERRUPTED",
          "飞书长连接已中断",
          {
            connected: false,
            interruptionCount: this.interruptionCount,
          },
        );
      }
      this.safeLog(
        "warn",
        current === "reconnecting"
          ? "FEISHU_CONNECTION_RECONNECTING"
          : "FEISHU_CONNECTION_DISCONNECTED",
        current === "reconnecting"
          ? "飞书 SDK 正在重连"
          : "飞书长连接已断开",
        {
          connected: false,
          reconnecting: current === "reconnecting",
          interruptionCount: this.interruptionCount,
        },
      );
    }
    return current;
  }

  private safeLog(
    level: keyof FeishuBotLogger,
    eventCode: FeishuEventCode,
    message: string,
    metadata?: FeishuLogMetadata,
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
      // Logging must never prevent event acknowledgement or poison the queue.
    }
  }
}

export async function startFeishuBot(
  options: FeishuBotOptions,
): Promise<FeishuBot> {
  const bot = new FeishuBot(options);
  await bot.start();
  return bot;
}

export function qualifyFeishuConversationId(chatId: string): string {
  return `feishu:${chatId}`;
}

function isValidNormalizedMessage(
  message: NormalizedMessage,
): boolean {
  return Boolean(
    message
    && nonEmptyString(message.messageId)
    && nonEmptyString(message.chatId)
    && (message.chatType === "p2p" || message.chatType === "group")
    && nonEmptyString(message.senderId)
    && nonEmptyString(message.content),
  );
}

function messageSensitiveValues(message: Partial<NormalizedMessage>): string[] {
  return compactSensitiveValues(
    message.messageId,
    message.chatId,
    message.senderId,
    message.senderName,
    message.rootId,
    message.threadId,
    message.replyToMessageId,
  );
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function positiveInteger(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

async function disconnectChannel(channel: FeishuChannel): Promise<void> {
  let disconnectFailure: unknown;
  try {
    await channel.disconnect();
  } catch (error) {
    disconnectFailure = error;
  }
  try {
    await channel.forceDisconnect?.();
  } catch (error) {
    disconnectFailure ??= error;
  }
  if (disconnectFailure !== undefined) throw disconnectFailure;
}

function errorMetadata(error: unknown): FeishuLogMetadata {
  if (error instanceof Error) {
    return {
      errorName: error.name,
      errorMessage: error.message,
    };
  }
  return { errorMessage: String(error) };
}

function compactSensitiveValues(
  ...values: Array<string | undefined>
): string[] {
  return values.filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

const IDENTIFIER_KEYS = new Set([
  "appid",
  "chatid",
  "conversationid",
  "messageid",
  "openid",
  "replyid",
  "senderid",
  "threadid",
  "userid",
]);
const SECRET_KEY_PATTERN =
  /authorization|body|clientsecret|appsecret|response|secret|token|webhook/i;

function sanitizeLogMetadata(
  metadata: FeishuLogMetadata,
  sensitiveValues: readonly string[],
): FeishuLogMetadata {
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
    return value.map((item) =>
      sanitizeLogValue("item", item, sensitiveValues, seen));
  }
  if (typeof value === "object") {
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    const nested: Record<string, unknown> = {};
    for (const [nestedKey, nestedValue] of Object.entries(value)) {
      nested[nestedKey] = sanitizeLogValue(
        nestedKey,
        nestedValue,
        sensitiveValues,
        seen,
      );
    }
    return nested;
  }
  return String(value);
}

function sanitizeLogText(
  value: string,
  sensitiveValues: readonly string[],
): string {
  let sanitized = value;
  const uniqueValues = [...new Set(sensitiveValues)]
    .filter(Boolean)
    .sort((left, right) => right.length - left.length);
  for (const sensitiveValue of uniqueValues) {
    sanitized = sanitized
      .split(sensitiveValue)
      .join(redactProcessIdentifier(sensitiveValue));
  }
  return sanitized
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url-redacted]")
    .replace(
      /\b(access[_-]?token|app[_-]?secret|client[_-]?secret|token)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]",
    );
}

function writeDefaultLog(
  level: keyof FeishuBotLogger,
  message: string,
  metadata?: FeishuLogMetadata,
): void {
  const serialized = JSON.stringify({
    component: "feishu",
    level,
    message,
    ...metadata,
  });
  if (level === "info") console.info(serialized);
  else if (level === "warn") console.warn(serialized);
  else console.error(serialized);
}
