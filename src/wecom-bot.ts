import {
  WSClient,
  generateReqId,
  type EnterChatEvent,
  type EventMessageWith,
  type Logger as WeComSdkLogger,
  type MixedMessage,
  type TemplateCard,
  type TemplateCardEventData,
  type TextMessage,
  type WsFrame,
  type WsFrameHeaders,
} from "@wecom/aibot-node-sdk";

import {
  type ChatCommandContext,
  type ChatConnectionState,
  type ChatConnectionStatus,
  type ChatPlatformBot,
} from "./chat-platform.js";
import { redactProcessIdentifier } from "./id-redaction.js";
import type { WeComOutboundReply } from "./wecom-cards.js";

const DEFAULT_MESSAGE_ID_TTL_MS = 10 * 60 * 1_000;
const DEFAULT_MAX_REMEMBERED_MESSAGE_IDS = 10_000;
const DEFAULT_MAX_QUEUED_MESSAGES = 100;
const DEFAULT_BUSY_REPLY_COOLDOWN_MS = 60_000;
const DEFAULT_MAX_BUSY_REPLY_TASKS = 4;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const OVERLOAD_LOG_SUMMARY_INTERVAL_MS = 60_000;
const DEFAULT_FAILURE_REPLY = "这次操作失败了，请稍后再试。";
const DEFAULT_BUSY_REPLY = "当前点歌请求较多，请稍后再试。";
const DEFAULT_WELCOME_REPLY =
  "🎧 你好，欢迎使用办公唱机（OfficeSpin）！\n直接发送歌名（如 `晴天 周杰伦`）、单曲链接（支持 Spotify / Apple Music / 网易云 / QQ / 酷狗 / 酷我 / B站 / YouTube），或输入 `队列` / `当前` / `切歌` / `点歌榜` / `帮助`。";

export type WeComConnectionStatus = ChatConnectionStatus;
export type WeComConnectionState = ChatConnectionState;

export type WeComCommandContext = ChatCommandContext & {
  platform: "wecom";
};

export type WeComMessageHandler = (
  rawText: string,
  context: WeComCommandContext,
) => WeComOutboundReply | Promise<WeComOutboundReply>;

export interface WeComCardActionContext {
  platform: "wecom";
  userId: string;
  userName: string;
  conversationId: string;
  chatId: string;
  eventKey: string;
  taskId: string;
}

export type WeComCardActionHandler = (
  context: WeComCardActionContext,
) => TemplateCard | null | Promise<TemplateCard | null>;

export interface WeComLogMetadata {
  readonly [key: string]: unknown;
}

export interface WeComBotLogger {
  info(message: string, metadata?: WeComLogMetadata): void;
  warn(message: string, metadata?: WeComLogMetadata): void;
  error(message: string, metadata?: WeComLogMetadata): void;
}

export interface WeComInboundMessage {
  messageId: string;
  chatId: string;
  chatType: "group" | "single";
  senderId: string;
  content: string;
  frame: WsFrameHeaders;
}

export interface WeComChannel {
  connect(): Promise<void>;
  disconnect(): Promise<void> | void;
  readonly isConnected: boolean;
  onMessage(handler: (message: WeComInboundMessage) => void): () => void;
  onEnterChat?(handler: (frame: WsFrame<EventMessageWith<EnterChatEvent>>) => void): () => void;
  onTemplateCardEvent?(
    handler: (frame: WsFrame<EventMessageWith<TemplateCardEventData>>) => void,
  ): () => void;
  onReconnecting(handler: () => void): () => void;
  onAuthenticated(handler: () => void): () => void;
  onDisconnected(handler: (reason: string) => void): () => void;
  onError(handler: (error: Error) => void): () => void;
  replyStream(
    frame: WsFrameHeaders,
    streamId: string,
    content: string,
    finish: boolean,
  ): Promise<void>;
  replyTemplateCard?(frame: WsFrameHeaders, card: TemplateCard): Promise<void>;
  updateTemplateCard?(frame: WsFrameHeaders, card: TemplateCard): Promise<void>;
  replyWelcome?(frame: WsFrameHeaders, text: string): Promise<void>;
  sendMarkdown?(chatId: string, content: string): Promise<void>;
}

export interface WeComChannelFactoryOptions {
  botId: string;
  secret: string;
  handshakeTimeoutMs: number;
}

export type WeComChannelFactory = (options: WeComChannelFactoryOptions) => WeComChannel;

export interface WeComBotOptions {
  botId: string;
  secret: string;
  handler: WeComMessageHandler;
  cardActionHandler?: WeComCardActionHandler;
  logger?: WeComBotLogger;
  messageIdTtlMs?: number;
  maxRememberedMessageIds?: number;
  maxQueuedMessages?: number;
  busyReplyCooldownMs?: number;
  maxBusyReplyTasks?: number;
  handshakeTimeoutMs?: number;
  failureReply?: string;
  busyReply?: string;
  welcomeReply?: string;
  allowDirectMessages?: boolean;
  pendingTextForMessage?: (rawText: string) => string | null;
  channel?: WeComChannel;
  channelFactory?: WeComChannelFactory;
  now?: () => number;
}

class SdkWeComChannel implements WeComChannel {
  private client: WSClient | undefined;
  private readonly messageHandlers = new Set<(message: WeComInboundMessage) => void>();
  private readonly enterChatHandlers = new Set<(frame: WsFrame<EventMessageWith<EnterChatEvent>>) => void>();
  private readonly templateCardHandlers = new Set<
    (frame: WsFrame<EventMessageWith<TemplateCardEventData>>) => void
  >();
  private readonly reconnectingHandlers = new Set<() => void>();
  private readonly authenticatedHandlers = new Set<() => void>();
  private readonly disconnectedHandlers = new Set<(reason: string) => void>();
  private readonly errorHandlers = new Set<(error: Error) => void>();

  constructor(private readonly options: WeComChannelFactoryOptions) {}

  get isConnected(): boolean {
    return Boolean(this.client?.isConnected);
  }

  async connect(): Promise<void> {
    const silentLogger: WeComSdkLogger = {
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    };

    const client = new WSClient({
      botId: this.options.botId,
      secret: this.options.secret,
      maxReconnectAttempts: -1,
      maxAuthFailureAttempts: 3,
      logger: silentLogger,
    });
    this.client = client;

    client.on("message.text", (frame: WsFrame<TextMessage>) => {
      const parsed = normalizeWeComTextFrame(frame);
      if (!parsed) return;
      for (const handler of this.messageHandlers) handler(parsed);
    });
    client.on("message.mixed", (frame: WsFrame<MixedMessage>) => {
      const parsed = normalizeWeComMixedFrame(frame);
      if (!parsed) return;
      for (const handler of this.messageHandlers) handler(parsed);
    });
    client.on("event.enter_chat", (frame: WsFrame<EventMessageWith<EnterChatEvent>>) => {
      for (const handler of this.enterChatHandlers) handler(frame);
    });
    client.on("event.template_card_event", (frame: WsFrame<EventMessageWith<TemplateCardEventData>>) => {
      for (const handler of this.templateCardHandlers) handler(frame);
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        client.disconnect();
        reject(
          new Error(
            `WeCom WebSocket handshake did not complete within ${this.options.handshakeTimeoutMs}ms`,
          ),
        );
      }, this.options.handshakeTimeoutMs);
      timer.unref?.();

      client.on("authenticated", () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
        for (const handler of this.authenticatedHandlers) handler();
      });

      client.on("reconnecting", () => {
        for (const handler of this.reconnectingHandlers) handler();
      });

      client.on("disconnected", (reason: string) => {
        for (const handler of this.disconnectedHandlers) handler(reason);
      });

      client.on("error", (error: Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          client.disconnect();
          reject(error);
          return;
        }
        for (const handler of this.errorHandlers) handler(error);
      });

      client.connect();
    });
  }

  disconnect(): void {
    this.client?.disconnect();
    this.client = undefined;
  }

  onMessage(handler: (message: WeComInboundMessage) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onEnterChat(handler: (frame: WsFrame<EventMessageWith<EnterChatEvent>>) => void): () => void {
    this.enterChatHandlers.add(handler);
    return () => this.enterChatHandlers.delete(handler);
  }

  onTemplateCardEvent(
    handler: (frame: WsFrame<EventMessageWith<TemplateCardEventData>>) => void,
  ): () => void {
    this.templateCardHandlers.add(handler);
    return () => this.templateCardHandlers.delete(handler);
  }

  onReconnecting(handler: () => void): () => void {
    this.reconnectingHandlers.add(handler);
    return () => this.reconnectingHandlers.delete(handler);
  }

  onAuthenticated(handler: () => void): () => void {
    this.authenticatedHandlers.add(handler);
    return () => this.authenticatedHandlers.delete(handler);
  }

  onDisconnected(handler: (reason: string) => void): () => void {
    this.disconnectedHandlers.add(handler);
    return () => this.disconnectedHandlers.delete(handler);
  }

  onError(handler: (error: Error) => void): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  async replyStream(
    frame: WsFrameHeaders,
    streamId: string,
    content: string,
    finish: boolean,
  ): Promise<void> {
    if (!this.client) throw new Error("WeCom WSClient is not connected");
    await this.client.replyStream(frame, streamId, content, finish);
  }

  async replyTemplateCard(frame: WsFrameHeaders, card: TemplateCard): Promise<void> {
    if (!this.client) throw new Error("WeCom WSClient is not connected");
    await this.client.replyTemplateCard(frame, card);
  }

  async updateTemplateCard(frame: WsFrameHeaders, card: TemplateCard): Promise<void> {
    if (!this.client) throw new Error("WeCom WSClient is not connected");
    await this.client.updateTemplateCard(frame, card);
  }

  async replyWelcome(frame: WsFrameHeaders, text: string): Promise<void> {
    if (!this.client) return;
    await this.client.replyWelcome(frame, {
      msgtype: "text",
      text: { content: text },
    });
  }

  async sendMarkdown(chatId: string, content: string): Promise<void> {
    if (!this.client) throw new Error("WeCom WSClient is not connected");
    await this.client.sendMessage(chatId, {
      msgtype: "markdown",
      markdown: { content },
    });
  }
}

const defaultChannelFactory: WeComChannelFactory = (options) => new SdkWeComChannel(options);

/**
 * WeCom (企业微信) AI Bot adapter over official WebSocket long connection
 * (`@wecom/aibot-node-sdk`). Requires only `botId` + `secret` with no public
 * callback URL, mirroring DingTalk Stream and Feishu WebSocket adapters.
 */
export class WeComBot implements ChatPlatformBot {
  readonly platform = "wecom" as const;

  private readonly channel: WeComChannel;
  private readonly handler: WeComMessageHandler;
  private readonly cardActionHandler?: WeComCardActionHandler;
  private readonly logger: WeComBotLogger;
  private readonly now: () => number;
  private readonly messageIdTtlMs: number;
  private readonly maxRememberedMessageIds: number;
  private readonly maxQueuedMessages: number;
  private readonly busyReplyCooldownMs: number;
  private readonly maxBusyReplyTasks: number;
  private readonly failureReply: string;
  private readonly busyReply: string;
  private readonly welcomeReply: string;
  private readonly allowDirectMessages: boolean;
  private readonly pendingTextForMessage?: (rawText: string) => string | null;
  private readonly baseSensitiveLogValues: readonly string[];

  private readonly seenMessageIds = new Map<string, number>();
  private readonly busyReplyNextAllowedAt = new Map<string, number>();
  private readonly busyReplyTasks = new Set<Promise<void>>();
  private processingTail: Promise<void> = Promise.resolve();
  private connectPromise: Promise<void> | undefined;
  private acceptingMessages = false;
  private pendingMessages = 0;
  private droppedMessages = 0;
  private lastConnectionStatus: WeComConnectionStatus = "stopped";
  private reconnectingFlag = false;
  private lastOverloadLogAt = 0;

  constructor(options: WeComBotOptions) {
    if (options.channel && options.channelFactory) {
      throw new Error("channel and channelFactory cannot both be provided");
    }
    if (!options.botId.trim()) throw new Error("botId must not be empty");
    if (!options.secret.trim()) throw new Error("secret must not be empty");

    this.handler = options.handler;
    this.cardActionHandler = options.cardActionHandler;
    this.logger = options.logger ?? defaultLogger;
    this.now = options.now ?? Date.now;
    this.messageIdTtlMs = positiveInteger(options.messageIdTtlMs, DEFAULT_MESSAGE_ID_TTL_MS, "messageIdTtlMs");
    this.maxRememberedMessageIds = positiveInteger(
      options.maxRememberedMessageIds,
      DEFAULT_MAX_REMEMBERED_MESSAGE_IDS,
      "maxRememberedMessageIds",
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
    this.welcomeReply = options.welcomeReply ?? DEFAULT_WELCOME_REPLY;
    this.allowDirectMessages = options.allowDirectMessages ?? true;
    this.pendingTextForMessage = options.pendingTextForMessage;
    this.baseSensitiveLogValues = [options.botId, options.secret];

    const factory = options.channelFactory ?? defaultChannelFactory;
    this.channel = options.channel ?? factory({
      botId: options.botId,
      secret: options.secret,
      handshakeTimeoutMs,
    });

    this.channel.onMessage(this.onMessage);
    this.channel.onEnterChat?.(this.onEnterChat);
    this.channel.onTemplateCardEvent?.(this.onTemplateCardEvent);
    this.channel.onReconnecting(() => {
      if (!this.acceptingMessages) return;
      this.reconnectingFlag = true;
      this.lastConnectionStatus = "reconnecting";
      this.safeLog("warn", "WECOM_CONNECTION_RECONNECTING", "企业微信长连接正在重连");
    });
    this.channel.onAuthenticated(() => {
      if (!this.acceptingMessages) return;
      const wasReconnecting = this.reconnectingFlag;
      this.reconnectingFlag = false;
      this.lastConnectionStatus = "connected";
      this.safeLog(
        "info",
        wasReconnecting ? "WECOM_CONNECTION_RECOVERED" : "WECOM_CONNECTION_CONNECTED",
        wasReconnecting ? "企业微信长连接已恢复" : "企业微信长连接已建立",
      );
    });
    this.channel.onDisconnected(() => {
      if (!this.acceptingMessages) return;
      if (!this.reconnectingFlag) {
        this.lastConnectionStatus = "disconnected";
      }
      this.safeLog("warn", "WECOM_CONNECTION_INTERRUPTED", "企业微信长连接已中断");
    });
    this.channel.onError((error) => {
      this.safeLog("error", "WECOM_CHANNEL_ERROR", "企业微信长连接通道报错", {
        errorName: error.name || "Error",
      });
    });
  }

  get isRunning(): boolean {
    return this.acceptingMessages;
  }

  async sendMarkdownToChat(chatId: string, content: string): Promise<void> {
    if (!this.channel.sendMarkdown) return;
    await this.channel.sendMarkdown(chatId, content);
  }

  get connectionState(): WeComConnectionState {
    const status = this.currentStatus();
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
    this.reconnectingFlag = false;
    this.lastConnectionStatus = "connecting";
    this.safeLog("info", "WECOM_CONNECTION_STARTING", "正在启动企业微信长连接");

    const connecting = Promise.resolve()
      .then(() => this.channel.connect())
      .then(() => {
        if (!this.acceptingMessages) {
          return Promise.resolve(this.channel.disconnect());
        }
        this.reconnectingFlag = false;
        this.lastConnectionStatus = "connected";
      })
      .catch(async (error: unknown) => {
        this.acceptingMessages = false;
        this.reconnectingFlag = false;
        this.lastConnectionStatus = "stopped";
        try {
          await this.channel.disconnect();
        } catch {
          // Preserve original failure.
        }
        this.safeLog("error", "WECOM_CONNECTION_START_FAILED", "企业微信长连接启动失败", {
          errorName: error instanceof Error ? error.name : "Error",
        });
        throw error;
      })
      .finally(() => {
        if (this.connectPromise === connecting) this.connectPromise = undefined;
      });

    this.connectPromise = connecting;
    await connecting;
  }

  async stop(): Promise<void> {
    const wasActive = this.acceptingMessages || this.connectPromise !== undefined;
    this.acceptingMessages = false;
    this.reconnectingFlag = false;
    if (wasActive) {
      try {
        await this.channel.disconnect();
      } catch {
        // Ignore teardown warnings.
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
    this.lastConnectionStatus = "stopped";
    if (wasActive) {
      this.safeLog("info", "WECOM_CONNECTION_STOPPED", "企业微信长连接已停止");
    }
  }

  private currentStatus(): WeComConnectionStatus {
    if (!this.acceptingMessages) return "stopped";
    if (this.reconnectingFlag) return "reconnecting";
    if (this.channel.isConnected) return "connected";
    if (this.connectPromise) return "connecting";
    return this.lastConnectionStatus === "connected" ? "disconnected" : this.lastConnectionStatus;
  }

  private readonly onEnterChat = (frame: WsFrame<EventMessageWith<EnterChatEvent>>): void => {
    if (!this.acceptingMessages || !this.allowDirectMessages) return;
    if (!this.channel.replyWelcome) return;
    void this.channel.replyWelcome(frame, this.welcomeReply).catch(() => undefined);
  };

  private readonly onTemplateCardEvent = (
    frame: WsFrame<EventMessageWith<TemplateCardEventData>>,
  ): void => {
    if (!this.acceptingMessages || !this.cardActionHandler || !this.channel.updateTemplateCard) return;
    const body = frame.body;
    const eventKey = body?.event?.event_key?.trim();
    const taskId = body?.event?.task_id?.trim();
    const userId = body?.from?.userid?.trim();
    if (!eventKey || !taskId || !userId) return;
    const chatId = body?.chattype === "group" ? (body.chatid?.trim() || userId) : userId;
    const context: WeComCardActionContext = {
      platform: "wecom",
      userId,
      userName: "",
      conversationId: `wecom:${chatId}`,
      chatId,
      eventKey,
      taskId,
    };
    void Promise.resolve()
      .then(() => this.cardActionHandler!(context))
      .then(async (nextCard) => {
        if (!nextCard || !this.channel.updateTemplateCard) return;
        await this.channel.updateTemplateCard(frame, { ...nextCard, task_id: taskId });
      })
      .catch(() => {
        this.safeLog("error", "WECOM_CARD_ACTION_FAILED", "企业微信模板卡片事件处理失败", {
          taskId,
        });
      });
  };

  private readonly onMessage = (message: WeComInboundMessage): void => {
    if (!this.acceptingMessages) return;
    if (message.chatType === "single" && !this.allowDirectMessages) {
      this.safeLog("info", "WECOM_MESSAGE_DIRECT_MESSAGES_DISABLED", "忽略已禁用的企业微信单聊消息", {
        messageId: message.messageId,
      });
      return;
    }
    if (!this.claimMessageId(message.messageId)) {
      this.safeLog("info", "WECOM_MESSAGE_DUPLICATE", "忽略重复的企业微信消息", {
        messageId: message.messageId,
      });
      return;
    }
    if (this.pendingMessages >= this.maxQueuedMessages) {
      this.droppedMessages += 1;
      const now = this.now();
      if (now - this.lastOverloadLogAt >= OVERLOAD_LOG_SUMMARY_INTERVAL_MS) {
        this.lastOverloadLogAt = now;
        this.safeLog("warn", "WECOM_MESSAGE_OVERLOAD", "企业微信业务队列已满，开始丢弃新消息", {
          queuedMessages: this.pendingMessages,
          droppedMessages: this.droppedMessages,
        });
      }
      this.scheduleBusyReply(message);
      return;
    }

    this.pendingMessages += 1;
    const process = async (): Promise<void> => {
      try {
        await this.processMessage(message);
      } finally {
        this.pendingMessages -= 1;
      }
    };
    this.processingTail = this.processingTail.then(process, process);
  };

  private async processMessage(message: WeComInboundMessage): Promise<void> {
    const cleanedText = stripLeadingWeComMention(message.content);
    const context: WeComCommandContext = {
      platform: "wecom",
      userId: message.senderId,
      userName: "",
      conversationId: `wecom:${message.chatId}`,
    };

    const streamId = generateReqId("stream");
    let reply: WeComOutboundReply;
    const usePendingStream = !this.channel.replyTemplateCard;
    if (usePendingStream) {
      const pendingText = this.pendingTextForMessage?.(cleanedText) ?? null;
      if (pendingText) {
        await this.channel.replyStream(message.frame, streamId, pendingText, false).catch(() => undefined);
      }
    }

    try {
      reply = await this.handler(cleanedText, context);
    } catch {
      this.safeLog("error", "WECOM_COMMAND_FAILED", "企业微信点歌命令处理失败", {
        messageId: message.messageId,
      });
      reply = this.failureReply;
    }

    if (typeof reply !== "string") {
      if (this.channel.replyTemplateCard) {
        try {
          await this.channel.replyTemplateCard(message.frame, reply.card);
          this.safeLog("info", "WECOM_REPLY_SENT", "企业微信模板卡片已发送", {
            messageId: message.messageId,
            replyKind: "card",
          });
          return;
        } catch {
          // Fall back to streaming Markdown when template card reply fails.
        }
      }
      reply = reply.fallbackText;
    }

    if (!reply.trim()) return;

    try {
      await this.channel.replyStream(message.frame, streamId, reply, true);
      this.safeLog("info", "WECOM_REPLY_SENT", "企业微信机器人回复已发送", {
        messageId: message.messageId,
      });
    } catch {
      this.safeLog("error", "WECOM_REPLY_FAILED", "发送企业微信流式回复失败", {
        messageId: message.messageId,
      });
    }
  }

  private scheduleBusyReply(message: WeComInboundMessage): void {
    const now = this.now();
    const nextAllowedAt = this.busyReplyNextAllowedAt.get(message.chatId);
    if (nextAllowedAt !== undefined && nextAllowedAt > now) return;
    if (this.busyReplyTasks.size >= this.maxBusyReplyTasks) return;

    this.busyReplyNextAllowedAt.set(message.chatId, now + this.busyReplyCooldownMs);
    const streamId = generateReqId("stream");
    const task = this.channel
      .replyStream(message.frame, streamId, this.busyReply, true)
      .catch(() => undefined)
      .finally(() => {
        this.busyReplyTasks.delete(task);
      });
    this.busyReplyTasks.add(task);
  }

  private claimMessageId(messageId: string): boolean {
    const now = this.now();
    for (const [knownId, expiresAt] of this.seenMessageIds) {
      if (expiresAt <= now) this.seenMessageIds.delete(knownId);
    }
    const existing = this.seenMessageIds.get(messageId);
    if (existing !== undefined && existing > now) return false;
    this.seenMessageIds.set(messageId, now + this.messageIdTtlMs);
    while (this.seenMessageIds.size > this.maxRememberedMessageIds) {
      const oldest = this.seenMessageIds.keys().next().value;
      if (oldest === undefined) break;
      this.seenMessageIds.delete(oldest);
    }
    return true;
  }

  private safeLog(
    level: keyof WeComBotLogger,
    eventCode: string,
    message: string,
    metadata: Record<string, unknown> = {},
  ): void {
    const sanitized: Record<string, unknown> = { eventCode };
    for (const [key, value] of Object.entries(metadata)) {
      if (typeof value === "string" && (key.toLowerCase().includes("id") || this.baseSensitiveLogValues.includes(value))) {
        sanitized[key] = redactProcessIdentifier(value);
      } else {
        sanitized[key] = value;
      }
    }
    this.logger[level](message, sanitized);
  }
}

export function stripLeadingWeComMention(raw: string): string {
  return raw
    .replace(/^(?:@[^\s@]+\s+)+/, "")
    .replace(/^@[^\s@]+$/, "")
    .trim();
}

function normalizeWeComTextFrame(frame: WsFrame<TextMessage>): WeComInboundMessage | null {
  const body = frame.body;
  if (!body?.msgid || !body.from?.userid) return null;
  const content = typeof body.text?.content === "string" ? body.text.content : "";
  const chatType = body.chattype === "group" ? "group" : "single";
  const chatId = chatType === "group" ? (body.chatid?.trim() || body.from.userid) : body.from.userid;
  return {
    messageId: body.msgid,
    chatId,
    chatType,
    senderId: body.from.userid,
    content,
    frame,
  };
}

function normalizeWeComMixedFrame(frame: WsFrame<MixedMessage>): WeComInboundMessage | null {
  const body = frame.body;
  if (!body?.msgid || !body.from?.userid) return null;
  const items = Array.isArray(body.mixed?.msg_item) ? body.mixed.msg_item : [];
  const content = items
    .filter((item) => item?.msgtype === "text" && typeof item.text?.content === "string")
    .map((item) => item.text!.content.trim())
    .filter(Boolean)
    .join(" ");
  if (!content) return null;
  const chatType = body.chattype === "group" ? "group" : "single";
  const chatId = chatType === "group" ? (body.chatid?.trim() || body.from.userid) : body.from.userid;
  return {
    messageId: body.msgid,
    chatId,
    chatType,
    senderId: body.from.userid,
    content,
    frame,
  };
}

function positiveInteger(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

const defaultLogger: WeComBotLogger = {
  info(message, metadata) {
    console.info(JSON.stringify({ component: "wecom", level: "info", message, ...metadata }));
  },
  warn(message, metadata) {
    console.warn(JSON.stringify({ component: "wecom", level: "warn", message, ...metadata }));
  },
  error(message, metadata) {
    console.error(JSON.stringify({ component: "wecom", level: "error", message, ...metadata }));
  },
};
