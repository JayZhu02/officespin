import {
  DWClient,
  EventAck,
  TOPIC_ROBOT,
  type DWClientDownStream,
} from "dingtalk-stream";

import type { CommandContext } from "./jukebox-service.js";

const DEFAULT_MESSAGE_ID_TTL_MS = 10 * 60 * 1_000;
const DEFAULT_MAX_REMEMBERED_MESSAGE_IDS = 10_000;
const DEFAULT_REPLY_TIMEOUT_MS = 15_000;
const DEFAULT_FAILURE_REPLY = "这次操作失败了，请稍后再试。";

export type DingTalkCommandContext = CommandContext & {
  /** DingTalk conversation ID, used to isolate state between groups. */
  conversationId: string;
};

export type DingTalkMessageHandler = (
  rawText: string,
  context: DingTalkCommandContext,
) => string | Promise<string>;

export interface DingTalkLogMetadata {
  readonly [key: string]: unknown;
}

export interface DingTalkBotLogger {
  info(message: string, metadata?: DingTalkLogMetadata): void;
  warn(message: string, metadata?: DingTalkLogMetadata): void;
  error(message: string, metadata?: DingTalkLogMetadata): void;
}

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
  /** Primarily useful for deterministic tests. */
  fetch?: typeof globalThis.fetch;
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
  errmsg?: unknown;
}

const defaultLogger: DingTalkBotLogger = {
  info(message, metadata) {
    console.info(`[DingTalk] ${message}`, ...(metadata ? [metadata] : []));
  },
  warn(message, metadata) {
    console.warn(`[DingTalk] ${message}`, ...(metadata ? [metadata] : []));
  },
  error(message, metadata) {
    console.error(`[DingTalk] ${message}`, ...(metadata ? [metadata] : []));
  },
};

/**
 * Owns the DingTalk Stream connection and serializes all jukebox commands.
 * The Stream callback itself only ACKs and enqueues work; it never waits for
 * Spotify or an outbound webhook request.
 */
export class DingTalkBot {
  private readonly client: DWClient;
  private readonly handler: DingTalkMessageHandler;
  private readonly logger: DingTalkBotLogger;
  private readonly fetch: typeof globalThis.fetch;
  private readonly messageIdTtlMs: number;
  private readonly maxRememberedMessageIds: number;
  private readonly replyTimeoutMs: number;
  private readonly failureReply: string;
  private readonly seenMessageIds = new Map<string, number>();

  private processingTail: Promise<void> = Promise.resolve();
  private connectPromise: Promise<void> | undefined;
  private acceptingMessages = false;
  private pendingMessages = 0;

  constructor(options: DingTalkBotOptions) {
    this.handler = options.handler;
    this.logger = options.logger ?? defaultLogger;
    this.fetch = options.fetch ?? globalThis.fetch;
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
    this.failureReply = options.failureReply ?? DEFAULT_FAILURE_REPLY;

    this.client = new DWClient({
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

  get queuedMessageCount(): number {
    return this.pendingMessages;
  }

  async start(): Promise<void> {
    if (this.acceptingMessages) {
      await this.connectPromise;
      return;
    }

    this.acceptingMessages = true;
    this.safeLog("info", "正在启动 Stream 连接");

    const connecting = this.client
      .connect()
      .then(() => {
        if (!this.acceptingMessages) {
          this.client.disconnect();
          return;
        }
        this.safeLog("info", "Stream 连接已启动", {
          connected: this.client.connected,
          topic: TOPIC_ROBOT,
        });
      })
      .catch((error: unknown) => {
        this.acceptingMessages = false;
        this.safeLog("error", "Stream 连接启动失败", errorMetadata(error));
        throw error;
      })
      .finally(() => {
        if (this.connectPromise === connecting) this.connectPromise = undefined;
      });

    this.connectPromise = connecting;
    await connecting;
  }

  /** Disconnects first, then waits for commands which were already ACKed. */
  async stop(): Promise<void> {
    const wasActive = this.acceptingMessages || this.connectPromise !== undefined;
    this.acceptingMessages = false;

    if (wasActive) {
      try {
        this.client.disconnect();
      } catch (error) {
        this.safeLog("warn", "关闭 Stream 连接时出错", errorMetadata(error));
      }
    }

    const connecting = this.connectPromise;
    if (connecting) await connecting.catch(() => undefined);
    await this.processingTail;
    this.seenMessageIds.clear();

    if (wasActive) this.safeLog("info", "Stream 连接已停止");
  }

  private readonly onRobotMessage = (event: DWClientDownStream): void => {
    // DingTalk retries unacknowledged callbacks. ACK before parsing, deduping,
    // invoking user code, or performing any network I/O.
    this.acknowledge(event);

    if (!this.acceptingMessages) {
      this.safeLog("warn", "忽略停止期间收到的消息", {
        streamMessageId: event.headers?.messageId,
      });
      return;
    }

    this.pendingMessages += 1;
    const process = async (): Promise<void> => {
      try {
        await this.processRobotMessage(event);
      } catch (error) {
        this.safeLog("error", "处理机器人消息时发生未预期错误", {
          streamMessageId: event.headers?.messageId,
          ...errorMetadata(error),
        });
      } finally {
        this.pendingMessages -= 1;
      }
    };

    // Use the same function on both branches so a defensive prior rejection
    // can never poison the queue or allow later commands to overtake it.
    this.processingTail = this.processingTail.then(process, process);
  };

  private acknowledge(event: DWClientDownStream): void {
    const messageId = nonEmptyString(event.headers?.messageId);
    if (!messageId) {
      this.safeLog("error", "无法 ACK：Stream 消息缺少 messageId");
      return;
    }

    const acknowledgement = {
      status: EventAck.SUCCESS,
      message: "OK",
    };

    try {
      // socketCallBackResponse was added after the first 2.1.x releases. The
      // send fallback preserves compatibility with the older official sample.
      const compatibleClient = this.client as unknown as {
        socketCallBackResponse?: (id: string, result: unknown) => void;
        send(id: string, result: unknown): void;
      };
      if (typeof compatibleClient.socketCallBackResponse === "function") {
        compatibleClient.socketCallBackResponse(messageId, acknowledgement);
      } else {
        compatibleClient.send(messageId, acknowledgement);
      }
    } catch (error) {
      this.safeLog("error", "Stream 消息 ACK 失败", {
        streamMessageId: messageId,
        ...errorMetadata(error),
      });
    }
  }

  private async processRobotMessage(event: DWClientDownStream): Promise<void> {
    let message: RobotTextMessage;
    try {
      message = parseRobotTextMessage(event.data);
    } catch (error) {
      this.safeLog("warn", "忽略格式不合法的机器人消息", {
        streamMessageId: event.headers?.messageId,
        ...errorMetadata(error),
      });
      return;
    }

    if (!this.claimMessageId(message.msgId)) {
      this.safeLog("info", "忽略重复的机器人消息", { msgId: message.msgId });
      return;
    }

    const userId = message.senderStaffId ?? message.senderId;
    if (!userId) {
      this.safeLog("warn", "忽略缺少发送者 ID 的机器人消息", { msgId: message.msgId });
      return;
    }

    let webhook: URL;
    try {
      webhook = validateDingTalkSessionWebhook(message.sessionWebhook);
    } catch (error) {
      this.safeLog("error", "拒绝不安全的 sessionWebhook", {
        msgId: message.msgId,
        ...errorMetadata(error),
      });
      return;
    }

    const context: DingTalkCommandContext = {
      userId,
      userName: message.senderNick ?? userId,
      conversationId: message.conversationId,
    };

    this.safeLog("info", "开始处理机器人消息", {
      msgId: message.msgId,
      conversationId: message.conversationId,
      userId,
      queued: this.pendingMessages,
    });

    let reply: string;
    try {
      reply = await this.handler(message.text.content, context);
    } catch (error) {
      this.safeLog("error", "点歌命令处理失败", {
        msgId: message.msgId,
        conversationId: message.conversationId,
        userId,
        ...errorMetadata(error),
      });
      reply = this.failureReply;
    }

    if (typeof reply !== "string" || reply.trim().length === 0) {
      this.safeLog("warn", "命令处理器未返回可发送的文本", { msgId: message.msgId });
      return;
    }

    try {
      await this.sendReply(webhook, reply, message.senderStaffId);
      this.safeLog("info", "机器人回复已发送", { msgId: message.msgId });
    } catch (error) {
      this.safeLog("error", "发送 sessionWebhook 回复失败", {
        msgId: message.msgId,
        ...errorMetadata(error),
      });
    }
  }

  private claimMessageId(messageId: string): boolean {
    const now = Date.now();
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

  private async sendReply(webhook: URL, content: string, senderStaffId?: string): Promise<void> {
    const response = await this.fetch(webhook, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        msgtype: "text",
        text: { content },
        at: {
          atUserIds: senderStaffId ? [senderStaffId] : [],
          isAtAll: false,
        },
      }),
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
      const message = typeof result.errmsg === "string" ? `: ${result.errmsg}` : "";
      throw new Error(`DingTalk webhook returned errcode ${result.errcode}${message}`);
    }
  }

  private safeLog(
    level: keyof DingTalkBotLogger,
    message: string,
    metadata?: DingTalkLogMetadata,
  ): void {
    try {
      this.logger[level](message, metadata);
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
