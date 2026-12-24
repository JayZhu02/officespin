import axios, { type AxiosProxyConfig } from "axios";
import {
  Client,
  Domain,
  EventDispatcher,
  LoggerLevel,
  normalize,
  normalizeCardAction,
  WSClient,
  type BotIdentity,
  type CardActionEvent,
  type Logger as LarkSdkLogger,
  type NormalizedMessage,
  type RawCardActionEvent,
  type RawMessageEvent,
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
import { UserVisibleError } from "./errors.js";
import {
  buildNoticeCard,
  buildProcessingCard,
  type FeishuCard2,
  type FeishuCardCallbackResponse,
  type FeishuOutboundReply,
} from "./feishu-cards.js";
import { redactProcessIdentifier } from "./id-redaction.js";
import { containsMusicShareUrl } from "./music-share-resolver.js";
import { isMusicTrackReference } from "./music-track-reference.js";

const DEFAULT_MESSAGE_ID_TTL_MS = 10 * 60 * 1_000;
const DEFAULT_MAX_REMEMBERED_MESSAGE_IDS = 10_000;
const DEFAULT_MAX_REMEMBERED_USER_NAMES = 2_000;
const DEFAULT_CONNECTION_STATE_POLL_MS = 1_000;
const DEFAULT_MAX_QUEUED_MESSAGES = 100;
const DEFAULT_BUSY_REPLY_COOLDOWN_MS = 60_000;
const DEFAULT_MAX_BUSY_REPLY_TASKS = 4;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const DEFAULT_CARD_ACTION_INLINE_TIMEOUT_MS = 2_200;
const DEFAULT_USER_NAME_LOOKUP_TIMEOUT_MS = 800;
const USER_NAME_CACHE_TTL_MS = 6 * 60 * 60 * 1_000;
const USER_NAME_NEGATIVE_CACHE_TTL_MS = 5 * 60 * 1_000;
const IMAGE_KEY_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
const IMAGE_KEY_MAX_ENTRIES = 500;
const IMAGE_UPLOAD_DENIED_BACKOFF_MS = 30 * 60 * 1_000;
const IMAGE_DOWNLOAD_TIMEOUT_MS = 2_500;
const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const CARD_PATCH_RETRY_DELAY_MS = 250;
const ALLOWED_COVER_IMAGE_HOSTS = new Set([
  "i.scdn.co",
  "mosaic.scdn.co",
  "image-cdn-ak.spotifycdn.com",
  "image-cdn-fa.spotifycdn.com",
]);
const MAX_CHAT_MEMBER_PAGES = 5;
const OVERLOAD_LOG_SUMMARY_INTERVAL_MS = 60_000;
const DEFAULT_FAILURE_REPLY = "这次操作失败了，请稍后再试。";
const DEFAULT_BUSY_REPLY = "当前点歌请求较多，请稍后再试。";

export type FeishuConnectionStatus = ChatConnectionStatus;
export type FeishuConnectionState = ChatConnectionState;
export type FeishuCommandContext = ChatCommandContext & {
  platform: "feishu";
  messageId?: string;
  replyToMessageId?: string;
};

export interface FeishuWelcomeEvent {
  kind: "group_added" | "p2p_entered";
  chatId: string;
  operatorId?: string;
  operatorName?: string;
}

export interface FeishuBotMenuEvent {
  eventKey: string;
  operatorId: string;
  operatorName?: string;
  chatId?: string;
}

export interface FeishuReactionEvent {
  messageId: string;
  chatId?: string;
  emojiType: string;
  operatorId: string;
  operatorName?: string;
}

export type FeishuWelcomeHandler = (
  event: FeishuWelcomeEvent,
) => FeishuMessageResult | null | undefined | Promise<FeishuMessageResult | null | undefined>;

export type FeishuBotMenuHandler = (
  event: FeishuBotMenuEvent,
  context: FeishuCommandContext,
) => FeishuMessageResult | null | undefined | Promise<FeishuMessageResult | null | undefined>;

export type FeishuReactionHandler = (
  event: FeishuReactionEvent,
  context: FeishuCommandContext,
) => FeishuMessageResult | null | undefined | Promise<FeishuMessageResult | null | undefined>;

export type FeishuMessageResult = string | FeishuOutboundReply;

export type FeishuMessageHandler = (
  rawText: string,
  context: FeishuCommandContext,
) => FeishuMessageResult | Promise<FeishuMessageResult>;

export interface FeishuCardActionContext {
  platform: "feishu";
  userId: string;
  userName: string;
  conversationId: string;
  chatId: string;
  messageId: string;
  actionTag: string;
  actionValue: unknown;
  actionName?: string;
  actionOption?: string;
  formValue?: Record<string, unknown>;
  inputValue?: string;
}

export type FeishuCardActionHandler = (
  context: FeishuCardActionContext,
) => FeishuCardCallbackResponse | Promise<FeishuCardCallbackResponse>;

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
 * connection, event, overload, card action, and reply behavior deterministic in tests.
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
  onCardAction?(
    handler: (
      event: CardActionEvent,
    ) => FeishuCardCallbackResponse | void | Promise<FeishuCardCallbackResponse | void>,
  ): FeishuUnsubscribe;
  onWelcome?(
    handler: (event: FeishuWelcomeEvent) => void | Promise<void>,
  ): FeishuUnsubscribe;
  onBotMenu?(
    handler: (event: FeishuBotMenuEvent) => void | Promise<void>,
  ): FeishuUnsubscribe;
  onReaction?(
    handler: (event: FeishuReactionEvent) => void | Promise<void>,
  ): FeishuUnsubscribe;
  send(
    to: string,
    input: SendInput,
    options?: SendOptions,
  ): Promise<SendResult>;
  sendToUser?(
    openId: string,
    input: SendInput,
  ): Promise<SendResult>;
  patchCard?(messageId: string, card: FeishuCard2): Promise<void>;
  deleteMessage?(messageId: string): Promise<void>;
  getMessageText?(messageId: string): Promise<string | undefined>;
  addReaction?(messageId: string, emojiType: string): Promise<string | undefined>;
  resolveUserName?(openId: string, chatId?: string): Promise<string | undefined>;
  uploadImageFromUrl?(imageUrl: string): Promise<string | undefined>;
  canUploadImages?(): boolean;
}

export interface FeishuChannelFactoryOptions {
  appId: string;
  appSecret: string;
  transport: "websocket";
  handshakeTimeoutMs: number;
  requireMention: boolean;
  dmMode: "open" | "disabled";
  /** Optional proxy URL (or getter) used when downloading external Spotify album covers. */
  coverProxyUrl?: string | (() => string | undefined);
}

export type FeishuChannelFactory = (
  options: FeishuChannelFactoryOptions,
) => FeishuChannel;

export interface FeishuBotOptions {
  appId: string;
  appSecret: string;
  handler: FeishuMessageHandler;
  cardActionHandler?: FeishuCardActionHandler;
  welcomeHandler?: FeishuWelcomeHandler;
  botMenuHandler?: FeishuBotMenuHandler;
  reactionHandler?: FeishuReactionHandler;
  cardActionInlineTimeoutMs?: number;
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
  /** Reply inside Feishu message threads to avoid flooding main group timelines. */
  replyInThread?: boolean;
  /** React with a lightweight emoji when receiving a song request message. */
  reactOnReceive?: boolean;
  /** Optional proxy URL (or getter) used when downloading external Spotify album covers. */
  coverProxyUrl?: string | (() => string | undefined);
  /** Optional placeholder card sent immediately before slow search/resolve commands and patched in place. */
  pendingCardForMessage?: (rawText: string) => FeishuCard2 | null;
  /** Optional callback notified whenever an outbound card is sent so callers can track message IDs. */
  onOutboundMessageSent?: (info: {
    chatId: string;
    messageId: string;
    replyKind: FeishuOutboundReply["kind"];
    rawText: string;
  }) => void;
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
  | "FEISHU_CARD_SEND_FALLBACK"
  | "FEISHU_CARD_ACTION_DROPPED_STOPPED"
  | "FEISHU_CARD_ACTION_PROCESSING"
  | "FEISHU_CARD_ACTION_FAILED"
  | "FEISHU_CARD_ACTION_DEFERRED"
  | "FEISHU_CARD_PATCH_FAILED"
  | "FEISHU_WELCOME_SENT"
  | "FEISHU_WELCOME_FAILED"
  | "FEISHU_BOT_MENU_PROCESSING"
  | "FEISHU_BOT_MENU_FAILED"
  | "FEISHU_REACTION_PROCESSING"
  | "FEISHU_REACTION_FAILED"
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

/**
 * Single-WebSocket Feishu transport over official SDK primitives (`Client` +
 * `WSClient` + `EventDispatcher`), keeping IM events and interactive card
 * callback responses (`card.action.trigger`) on one connection.
 */
class SdkFeishuChannel implements FeishuChannel {
  private readonly rawClient: Client;
  private readonly wsLogger: LarkSdkLogger;
  private readonly restLogger: LarkSdkLogger;
  private rawWsClient: WSClient | undefined;
  private botIdentity: BotIdentity | undefined;
  private readonly userNameCache = new Map<
    string,
    { name: string | undefined; expiresAt: number }
  >();
  private readonly imageKeyCache = new Map<
    string,
    { imageKey: string; expiresAt: number }
  >();
  private imageUploadDeniedUntil = 0;
  private imageUploadVerified = false;
  private imageUploadProbe: Promise<void> | undefined;
  private readonly messageHandlers = new Set<(message: NormalizedMessage) => void | Promise<void>>();
  private readonly errorHandlers = new Set<(error: Error) => void>();
  private readonly reconnectingHandlers = new Set<() => void>();
  private readonly reconnectedHandlers = new Set<() => void>();
  private readonly welcomeHandlers = new Set<(event: FeishuWelcomeEvent) => void | Promise<void>>();
  private readonly botMenuHandlers = new Set<(event: FeishuBotMenuEvent) => void | Promise<void>>();
  private readonly reactionHandlers = new Set<(event: FeishuReactionEvent) => void | Promise<void>>();
  private cardActionHandler:
    | ((
        event: CardActionEvent,
      ) => FeishuCardCallbackResponse | void | Promise<FeishuCardCallbackResponse | void>)
    | undefined;

  constructor(private readonly options: FeishuChannelFactoryOptions) {
    this.wsLogger = {
      error: (...args: unknown[]) => {
        const extracted = extractSdkError(args);
        if (extracted) this.emitError(extracted);
      },
      warn: () => undefined,
      info: () => undefined,
      debug: () => undefined,
      trace: () => undefined,
    };
    // REST callers handle and log their own errors; silencing Client's internal
    // console/logger error dump avoids false FEISHU_CHANNEL_ERROR alerts on
    // expected optional fallbacks (contact lookup, optional cover image upload).
    this.restLogger = {
      error: () => undefined,
      warn: () => undefined,
      info: () => undefined,
      debug: () => undefined,
      trace: () => undefined,
    };
    this.rawClient = new Client({
      appId: options.appId,
      appSecret: options.appSecret,
      domain: Domain.Feishu,
      logger: this.restLogger,
      loggerLevel: LoggerLevel.error,
    });
  }

  async connect(): Promise<void> {
    const botIdentity = await this.fetchBotIdentity();
    this.botIdentity = botIdentity;
    const dispatcher = new EventDispatcher({
      logger: this.wsLogger,
      loggerLevel: LoggerLevel.error,
    }).register({
      "im.message.receive_v1": async (raw: unknown) => {
        try {
          const message = await normalize(raw as RawMessageEvent, {
            botIdentity,
            stripBotMentions: true,
          });
          const enriched = enrichInteractiveShareMessage(message, raw);
          for (const handler of this.messageHandlers) {
            await handler(enriched);
          }
        } catch (error) {
          this.emitError(error instanceof Error ? error : new Error(String(error)));
        }
      },
      "card.action.trigger": async (raw: unknown) => {
        const event = normalizeCardAction(raw as RawCardActionEvent, { includeRaw: true });
        if (!event || !this.cardActionHandler) return undefined;
        return await this.cardActionHandler(event);
      },
      "im.chat.member.bot.added_v1": async (raw: unknown) => {
        const parsed = extractWelcomeEvent(raw, "group_added");
        if (!parsed) return;
        for (const handler of this.welcomeHandlers) {
          await handler(parsed);
        }
      },
      "im.chat.access_event.bot_p2p_chat_entered_v1": async (raw: unknown) => {
        const parsed = extractWelcomeEvent(raw, "p2p_entered");
        if (!parsed) return;
        for (const handler of this.welcomeHandlers) {
          await handler(parsed);
        }
      },
      "application.bot.menu_v6": async (raw: unknown) => {
        const parsed = extractBotMenuEvent(raw);
        if (!parsed) return;
        for (const handler of this.botMenuHandlers) {
          await handler(parsed);
        }
      },
      "im.message.reaction.created_v1": async (raw: unknown) => {
        const parsed = extractReactionEvent(raw, botIdentity.openId);
        if (!parsed) return;
        for (const handler of this.reactionHandlers) {
          await handler(parsed);
        }
      },
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(
          new Error(
            `Feishu WebSocket handshake did not complete within ${this.options.handshakeTimeoutMs}ms`,
          ),
        );
      }, this.options.handshakeTimeoutMs);

      const wsClient = new WSClient({
        appId: this.options.appId,
        appSecret: this.options.appSecret,
        domain: Domain.Feishu,
        logger: this.wsLogger,
        loggerLevel: LoggerLevel.error,
        autoReconnect: true,
        handshakeTimeoutMs: this.options.handshakeTimeoutMs,
        onReady: () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        },
        onError: (error) => {
          if (settled) {
            this.emitError(error);
            return;
          }
          settled = true;
          clearTimeout(timer);
          reject(error);
        },
        onReconnecting: () => {
          for (const handler of this.reconnectingHandlers) handler();
        },
        onReconnected: () => {
          for (const handler of this.reconnectedHandlers) handler();
        },
      });
      this.rawWsClient = wsClient;
      wsClient.start({ eventDispatcher: dispatcher });
    });
  }

  disconnect(): void {
    this.rawWsClient?.close({});
    this.rawWsClient = undefined;
  }

  forceDisconnect(): void {
    this.rawWsClient?.close({ force: true });
    this.rawWsClient = undefined;
  }

  getConnectionStatus(): WSConnectionStatus | undefined {
    return this.rawWsClient?.getConnectionStatus();
  }

  on(
    name: "message",
    handler: (message: NormalizedMessage) => void | Promise<void>,
  ): FeishuUnsubscribe;
  on(name: "error", handler: (error: Error) => void): FeishuUnsubscribe;
  on(
    name: "reconnecting" | "reconnected",
    handler: () => void,
  ): FeishuUnsubscribe;
  on(
    name: "message" | "error" | "reconnecting" | "reconnected",
    handler:
      | ((message: NormalizedMessage) => void | Promise<void>)
      | ((error: Error) => void)
      | (() => void),
  ): FeishuUnsubscribe {
    if (name === "message") {
      const typed = handler as (message: NormalizedMessage) => void | Promise<void>;
      this.messageHandlers.add(typed);
      return () => {
        this.messageHandlers.delete(typed);
      };
    }
    if (name === "error") {
      const typed = handler as (error: Error) => void;
      this.errorHandlers.add(typed);
      return () => {
        this.errorHandlers.delete(typed);
      };
    }
    const set = name === "reconnecting" ? this.reconnectingHandlers : this.reconnectedHandlers;
    const typed = handler as () => void;
    set.add(typed);
    return () => {
      set.delete(typed);
    };
  }

  onCardAction(
    handler: (
      event: CardActionEvent,
    ) => FeishuCardCallbackResponse | void | Promise<FeishuCardCallbackResponse | void>,
  ): FeishuUnsubscribe {
    this.cardActionHandler = handler;
    return () => {
      if (this.cardActionHandler === handler) {
        this.cardActionHandler = undefined;
      }
    };
  }

  onWelcome(handler: (event: FeishuWelcomeEvent) => void | Promise<void>): FeishuUnsubscribe {
    this.welcomeHandlers.add(handler);
    return () => {
      this.welcomeHandlers.delete(handler);
    };
  }

  onBotMenu(handler: (event: FeishuBotMenuEvent) => void | Promise<void>): FeishuUnsubscribe {
    this.botMenuHandlers.add(handler);
    return () => {
      this.botMenuHandlers.delete(handler);
    };
  }

  onReaction(handler: (event: FeishuReactionEvent) => void | Promise<void>): FeishuUnsubscribe {
    this.reactionHandlers.add(handler);
    return () => {
      this.reactionHandlers.delete(handler);
    };
  }

  async sendToUser(openId: string, input: SendInput): Promise<SendResult> {
    const { msgType, content } = serializeSendInput(input);
    const createResponse = await this.rawClient.im.v1.message.create({
      params: { receive_id_type: "open_id" },
      data: {
        receive_id: openId,
        msg_type: msgType,
        content: JSON.stringify(content),
      },
    });
    const messageId = createResponse?.data?.message_id;
    if (!messageId) {
      throw new Error("Feishu create(open_id) response missing message_id");
    }
    return { messageId };
  }

  async send(
    to: string,
    input: SendInput,
    options: SendOptions = {},
  ): Promise<SendResult> {
    const { msgType, content } = serializeSendInput(input);
    const serializedContent = JSON.stringify(content);

    if (options.replyTo) {
      try {
        const replyResponse = await this.rawClient.im.v1.message.reply({
          path: { message_id: options.replyTo },
          data: {
            msg_type: msgType,
            content: serializedContent,
            reply_in_thread: options.replyInThread,
          },
        });
        const messageId = replyResponse?.data?.message_id;
        if (!messageId) {
          throw new Error("Feishu reply response missing message_id");
        }
        return { messageId };
      } catch (error) {
        if (!isReplyTargetGoneError(error)) {
          throw error;
        }
      }
    }

    const createResponse = await this.rawClient.im.v1.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: to,
        msg_type: msgType,
        content: serializedContent,
      },
    });
    const messageId = createResponse?.data?.message_id;
    if (!messageId) {
      throw new Error("Feishu create response missing message_id");
    }
    return { messageId };
  }

  async patchCard(messageId: string, card: FeishuCard2): Promise<void> {
    await this.rawClient.im.v1.message.patch({
      path: { message_id: messageId },
      data: {
        content: JSON.stringify(card),
      },
    });
  }

  async deleteMessage(messageId: string): Promise<void> {
    await this.rawClient.im.v1.message.delete({
      path: { message_id: messageId },
    });
  }

  async getMessageText(messageId: string): Promise<string | undefined> {
    const normalizedId = nonEmptyString(messageId);
    if (!normalizedId) return undefined;
    try {
      const response = await this.rawClient.im.v1.message.get({
        path: { message_id: normalizedId },
      });
      const item = response?.data?.items?.[0];
      if (!item) return undefined;
      return extractTextFromRawFeishuMessageBody(item.msg_type, item.body?.content);
    } catch {
      return undefined;
    }
  }

  async addReaction(messageId: string, emojiType: string): Promise<string | undefined> {
    const normalizedId = nonEmptyString(messageId);
    const normalizedEmoji = nonEmptyString(emojiType);
    if (!normalizedId || !normalizedEmoji) return undefined;
    try {
      const response = await this.rawClient.im.v1.messageReaction.create({
        path: { message_id: normalizedId },
        data: {
          reaction_type: {
            emoji_type: normalizedEmoji,
          },
        },
      });
      return nonEmptyString(response?.data?.reaction_id);
    } catch {
      return undefined;
    }
  }

  canUploadImages(): boolean {
    return Date.now() >= this.imageUploadDeniedUntil;
  }

  async uploadImageFromUrl(imageUrl: string): Promise<string | undefined> {
    const safeUrl = parseAllowedCoverImageUrl(imageUrl);
    if (!safeUrl) return undefined;

    const now = Date.now();
    if (this.imageUploadDeniedUntil > now) return undefined;

    const cached = this.imageKeyCache.get(safeUrl);
    if (cached && cached.expiresAt > now) {
      this.imageKeyCache.delete(safeUrl);
      this.imageKeyCache.set(safeUrl, cached);
      return cached.imageKey;
    }
    if (cached) {
      this.imageKeyCache.delete(safeUrl);
    }

    // Before im:resource permission is verified, serialize the very first probe
    // so a 5-track search card does not fire 5 failing uploads simultaneously.
    if (!this.imageUploadVerified && this.imageUploadProbe) {
      await this.imageUploadProbe;
      if (this.imageUploadDeniedUntil > Date.now()) return undefined;
      const afterProbe = this.imageKeyCache.get(safeUrl);
      if (afterProbe && afterProbe.expiresAt > Date.now()) return afterProbe.imageKey;
    }

    const runUpload = async (): Promise<string | undefined> => {
      try {
        const imageBuffer = await this.downloadCoverImage(safeUrl);
        if (!imageBuffer) return undefined;
        const uploaded = await this.rawClient.im.v1.image.create({
          data: {
            image_type: "message",
            image: imageBuffer,
          },
        });
        const imageKey = nonEmptyString(uploaded?.image_key);
        if (!imageKey) return undefined;

        this.imageUploadVerified = true;
        const storedAt = Date.now();
        this.imageKeyCache.delete(safeUrl);
        this.imageKeyCache.set(safeUrl, {
          imageKey,
          expiresAt: storedAt + IMAGE_KEY_CACHE_TTL_MS,
        });
        while (this.imageKeyCache.size > IMAGE_KEY_MAX_ENTRIES) {
          const oldest = this.imageKeyCache.keys().next().value;
          if (oldest === undefined) break;
          this.imageKeyCache.delete(oldest);
        }
        return imageKey;
      } catch (error) {
        if (isFeishuPermissionError(error)) {
          this.imageUploadDeniedUntil = Date.now() + IMAGE_UPLOAD_DENIED_BACKOFF_MS;
        }
        return undefined;
      }
    };

    if (!this.imageUploadVerified && !this.imageUploadProbe) {
      let result: string | undefined;
      const probe = runUpload().then((key) => {
        result = key;
      });
      this.imageUploadProbe = probe;
      try {
        await probe;
      } finally {
        if (this.imageUploadProbe === probe) this.imageUploadProbe = undefined;
      }
      return result;
    }

    return runUpload();
  }

  async resolveUserName(openId: string, chatId?: string): Promise<string | undefined> {
    const normalizedOpenId = nonEmptyString(openId);
    if (!normalizedOpenId) return undefined;

    const now = Date.now();
    const cached = this.readCachedUserName(normalizedOpenId, now);
    if (cached.hit) return cached.name;

    try {
      const response = await this.rawClient.contact.v3.user.get({
        path: { user_id: normalizedOpenId },
        params: { user_id_type: "open_id" },
      });
      const user = response?.data?.user;
      const resolved = nonEmptyString(user?.name)
        ?? nonEmptyString(user?.nickname)
        ?? nonEmptyString(user?.en_name);
      if (resolved) {
        this.writeCachedUserName(normalizedOpenId, resolved, now + USER_NAME_CACHE_TTL_MS);
        return resolved;
      }
    } catch {
      // Missing contact:user.base:readonly or external tenant restriction; fall back below.
    }

    const normalizedChatId = nonEmptyString(chatId);
    if (normalizedChatId) {
      try {
        let pageToken: string | undefined;
        let matchedName: string | undefined;
        for (let page = 0; page < MAX_CHAT_MEMBER_PAGES; page += 1) {
          const membersResponse = await this.rawClient.im.v1.chatMembers.get({
            path: { chat_id: normalizedChatId },
            params: {
              member_id_type: "open_id",
              page_size: 100,
              ...(pageToken ? { page_token: pageToken } : {}),
            },
          });
          const items = membersResponse?.data?.items ?? [];
          for (const member of items) {
            const memberId = nonEmptyString(member.member_id);
            const memberName = nonEmptyString(member.name);
            if (!memberId || !memberName) continue;
            this.writeCachedUserName(memberId, memberName, now + USER_NAME_CACHE_TTL_MS);
            if (memberId === normalizedOpenId) {
              matchedName = memberName;
            }
          }
          if (matchedName || !membersResponse?.data?.has_more || !membersResponse?.data?.page_token) {
            break;
          }
          pageToken = membersResponse.data.page_token;
        }
        if (matchedName) return matchedName;
      } catch {
        // Missing im:chat.members:read or im:chat:readonly; fall back to negative cache.
      }
    }

    this.writeCachedUserName(
      normalizedOpenId,
      undefined,
      now + USER_NAME_NEGATIVE_CACHE_TTL_MS,
    );
    return undefined;
  }

  private readCachedUserName(
    openId: string,
    now: number,
  ): { hit: true; name: string | undefined } | { hit: false } {
    const entry = this.userNameCache.get(openId);
    if (!entry) return { hit: false };
    if (entry.expiresAt <= now) {
      this.userNameCache.delete(openId);
      return { hit: false };
    }
    return { hit: true, name: entry.name };
  }

  private writeCachedUserName(
    openId: string,
    name: string | undefined,
    expiresAt: number,
  ): void {
    this.userNameCache.delete(openId);
    this.userNameCache.set(openId, { name, expiresAt });
    while (this.userNameCache.size > DEFAULT_MAX_REMEMBERED_USER_NAMES) {
      const oldest = this.userNameCache.keys().next().value;
      if (oldest === undefined) break;
      this.userNameCache.delete(oldest);
    }
  }

  private async downloadCoverImage(safeUrl: string): Promise<Buffer | undefined> {
    const rawProxy = typeof this.options.coverProxyUrl === "function"
      ? this.options.coverProxyUrl()
      : this.options.coverProxyUrl;
    const proxy = toAxiosProxyConfig(rawProxy);
    if (proxy) {
      const response = await axios.get<ArrayBuffer>(safeUrl, {
        responseType: "arraybuffer",
        timeout: IMAGE_DOWNLOAD_TIMEOUT_MS,
        maxContentLength: IMAGE_MAX_BYTES,
        maxBodyLength: IMAGE_MAX_BYTES,
        proxy,
        validateStatus: (status) => status >= 200 && status < 300,
      });
      const buffer = Buffer.from(response.data);
      if (buffer.byteLength === 0 || buffer.byteLength > IMAGE_MAX_BYTES) return undefined;
      return buffer;
    }

    const response = await fetch(safeUrl, {
      signal: AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(contentLength) && contentLength > IMAGE_MAX_BYTES) {
      return undefined;
    }
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength === 0 || arrayBuffer.byteLength > IMAGE_MAX_BYTES) {
      return undefined;
    }
    return Buffer.from(arrayBuffer);
  }

  private async fetchBotIdentity(): Promise<BotIdentity> {
    const response = (await this.rawClient.request({
      url: "/open-apis/bot/v3/info",
      method: "GET",
    })) as { bot?: { open_id?: string; app_name?: string } };
    const openId = response?.bot?.open_id;
    if (!openId) {
      throw new Error("Could not resolve Feishu bot identity via /open-apis/bot/v3/info");
    }
    return {
      openId,
      name: response.bot?.app_name ?? "bot",
    };
  }

  private emitError(error: Error): void {
    for (const handler of this.errorHandlers) handler(error);
  }
}

const defaultChannelFactory: FeishuChannelFactory = (options) =>
  new SdkFeishuChannel(options);

/**
 * Feishu self-built application adapter using WebSocket long connection.
 * Event callbacks validate, deduplicate, and enqueue work so the SDK can
 * acknowledge inbound events without waiting on Spotify or outbound replies,
 * while interactive card callbacks race a 2.2s inline deadline and fall back
 * to async `im.v1.message.patch` updates.
 */
export class FeishuBot implements ChatPlatformBot {
  readonly platform = "feishu" as const;

  private readonly channel: FeishuChannel;
  private readonly handler: FeishuMessageHandler;
  private readonly cardActionHandler?: FeishuCardActionHandler;
  private readonly welcomeHandler?: FeishuWelcomeHandler;
  private readonly botMenuHandler?: FeishuBotMenuHandler;
  private readonly reactionHandler?: FeishuReactionHandler;
  private readonly onOutboundMessageSent?: FeishuBotOptions["onOutboundMessageSent"];
  private readonly cardActionInlineTimeoutMs: number;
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
  private readonly replyInThread: boolean;
  private readonly reactOnReceive: boolean;
  private readonly pendingCardForMessage?: (rawText: string) => FeishuCard2 | null;
  private readonly baseSensitiveLogValues: readonly string[];
  private readonly seenMessageIds = new Map<string, number>();
  private readonly seenWelcomeChats = new Map<string, number>();
  private readonly userNames = new Map<string, string>();
  private readonly busyReplyNextAllowedAt = new Map<string, number>();
  private readonly busyReplyTasks = new Set<Promise<void>>();
  private readonly inFlightCardTasks = new Set<Promise<void>>();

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
    this.cardActionHandler = options.cardActionHandler;
    this.welcomeHandler = options.welcomeHandler;
    this.botMenuHandler = options.botMenuHandler;
    this.reactionHandler = options.reactionHandler;
    this.onOutboundMessageSent = options.onOutboundMessageSent;
    this.cardActionInlineTimeoutMs = positiveInteger(
      options.cardActionInlineTimeoutMs,
      DEFAULT_CARD_ACTION_INLINE_TIMEOUT_MS,
      "cardActionInlineTimeoutMs",
    );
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
    this.replyInThread = options.replyInThread ?? false;
    this.reactOnReceive = options.reactOnReceive ?? true;
    this.pendingCardForMessage = options.pendingCardForMessage;
    this.baseSensitiveLogValues = [options.appId, options.appSecret];

    const factory = options.channelFactory ?? defaultChannelFactory;
    this.channel = options.channel ?? factory({
      appId: options.appId,
      appSecret: options.appSecret,
      transport: "websocket",
      handshakeTimeoutMs,
      requireMention: this.requireMention,
      dmMode: this.allowDirectMessages ? "open" : "disabled",
      ...(options.coverProxyUrl !== undefined ? { coverProxyUrl: options.coverProxyUrl } : {}),
    });

    this.channel.on("message", this.onMessage);
    this.channel.on("reconnecting", this.onReconnecting);
    this.channel.on("reconnected", this.onReconnected);
    this.channel.on("error", this.onChannelError);
    this.channel.onCardAction?.(this.onCardAction);
    this.channel.onWelcome?.(this.onWelcome);
    this.channel.onBotMenu?.(this.onBotMenu);
    this.channel.onReaction?.(this.onReaction);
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
    if (this.inFlightCardTasks.size > 0) {
      await Promise.allSettled([...this.inFlightCardTasks]);
    }

    this.seenMessageIds.clear();
    this.userNames.clear();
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

  canUploadCoverImage(): boolean {
    if (!this.channel.uploadImageFromUrl) return false;
    return this.channel.canUploadImages ? this.channel.canUploadImages() : true;
  }

  async uploadCoverImage(imageUrl: string): Promise<string | undefined> {
    if (!this.canUploadCoverImage()) return undefined;
    try {
      return await this.channel.uploadImageFromUrl!(imageUrl);
    } catch {
      return undefined;
    }
  }

  async sendCardToChat(
    chatId: string,
    card: FeishuCard2,
    fallbackText: string,
    options?: { replyToMessageId?: string; replyInThread?: boolean },
  ): Promise<string | undefined> {
    const normalizedChatId = nonEmptyString(chatId);
    if (!normalizedChatId || !this.acceptingMessages) return undefined;
    const sendOptions: SendOptions = options?.replyToMessageId
      ? {
          replyTo: options.replyToMessageId,
          ...(options.replyInThread ?? this.replyInThread ? { replyInThread: true } : {}),
        }
      : {};
    try {
      const sent = await this.channel.send(normalizedChatId, { card }, sendOptions);
      return sent.messageId;
    } catch {
      if (fallbackText.trim().length > 0) {
        const fallback = await this.channel
          .send(normalizedChatId, { text: fallbackText }, sendOptions)
          .catch(() => undefined);
        return fallback?.messageId;
      }
      return undefined;
    }
  }

  async patchCardInChat(
    messageId: string,
    card: FeishuCard2,
  ): Promise<"patched" | "not_found" | "failed"> {
    const normalizedId = nonEmptyString(messageId);
    if (!normalizedId || !this.acceptingMessages || !this.channel.patchCard) {
      return "failed";
    }
    try {
      await this.channel.patchCard(normalizedId, card);
      return "patched";
    } catch (error) {
      if (isReplyTargetGoneError(error)) {
        return "not_found";
      }
      return "failed";
    }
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
        {
          messageId: message?.messageId,
          contentType: message?.rawContentType,
          hasContent: Boolean(nonEmptyString(message?.content)),
        },
        sensitiveValues,
      );
      return;
    }

    this.rememberUserName(message.senderId, message.senderName);

    const supportedContentType =
      message.rawContentType === "text"
      || message.rawContentType === "post"
      || (
        (message.rawContentType === "interactive" || message.rawContentType === "share_chat")
        && Boolean(nonEmptyString(message.content))
      );
    if (!supportedContentType) {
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

  private readonly onCardAction = async (
    event: CardActionEvent,
  ): Promise<FeishuCardCallbackResponse | void> => {
    const sensitiveValues = compactSensitiveValues(
      event.messageId,
      event.chatId,
      event.operator?.openId,
      event.operator?.userId,
      event.operator?.name,
    );

    if (!this.acceptingMessages) {
      this.safeLog(
        "warn",
        "FEISHU_CARD_ACTION_DROPPED_STOPPED",
        "忽略停止期间收到的飞书卡片交互",
        { messageId: event?.messageId },
        sensitiveValues,
      );
      return undefined;
    }

    if (!this.cardActionHandler) {
      return undefined;
    }

    const operatorName = nonEmptyString(event.operator.name);
    if (operatorName) {
      this.rememberUserName(event.operator.openId, operatorName);
    }

    this.safeLog(
      "info",
      "FEISHU_CARD_ACTION_PROCESSING",
      "开始处理飞书卡片交互",
      {
        messageId: event.messageId,
        chatId: event.chatId,
        openId: event.operator.openId,
        actionTag: event.action.tag,
      },
      sensitiveValues,
    );

    const workPromise = (async () => {
      const resolvedName = await this.resolveDisplayName(
        event.operator.openId,
        event.chatId,
        operatorName,
      );
      const rawAction = extractRawCardActionFields(event.raw);
      const context: FeishuCardActionContext = {
        platform: "feishu",
        userId: event.operator.openId,
        userName: resolvedName,
        conversationId: qualifyFeishuConversationId(event.chatId),
        chatId: event.chatId,
        messageId: event.messageId,
        actionTag: event.action.tag,
        actionValue: event.action.value,
        actionName: event.action.name,
        actionOption: event.action.option ?? rawAction.option,
        formValue: rawAction.formValue,
        inputValue: rawAction.inputValue,
      };
      return await this.cardActionHandler!(context);
    })();
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const raceResult = await Promise.race([
      workPromise.then(
        (response) => ({ settled: true as const, ok: true as const, response }),
        (error: unknown) => ({ settled: true as const, ok: false as const, error }),
      ),
      new Promise<{ settled: false }>((resolve) => {
        timeoutHandle = setTimeout(() => {
          resolve({ settled: false });
        }, this.cardActionInlineTimeoutMs);
        timeoutHandle.unref?.();
      }),
    ]);
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }

    if (raceResult.settled) {
      if (raceResult.ok) {
        return raceResult.response;
      }
      this.safeLog(
        "error",
        "FEISHU_CARD_ACTION_FAILED",
        "飞书卡片交互处理失败",
        {
          messageId: event.messageId,
          chatId: event.chatId,
          openId: event.operator.openId,
          ...errorMetadata(raceResult.error),
        },
        sensitiveValues,
      );
      return {
        toast: {
          type: "error",
          content: toSafeCardErrorMessage(raceResult.error, this.failureReply),
        },
      };
    }

    this.safeLog(
      "info",
      "FEISHU_CARD_ACTION_DEFERRED",
      "飞书卡片交互超过内联响应窗口，转为异步更新卡片",
      {
        messageId: event.messageId,
        chatId: event.chatId,
        openId: event.operator.openId,
      },
      sensitiveValues,
    );

    const backgroundTask = workPromise
      .then(async (response) => {
        const nextCard = response.card?.data;
        if (!nextCard || !this.channel.patchCard) return;
        await this.patchCardWithRetry(event.messageId, nextCard);
      })
      .catch(async (error: unknown) => {
        this.safeLog(
          "error",
          "FEISHU_CARD_ACTION_FAILED",
          "异步飞书卡片交互失败",
          {
            messageId: event.messageId,
            chatId: event.chatId,
            openId: event.operator.openId,
            ...errorMetadata(error),
          },
          sensitiveValues,
        );
        if (!this.channel.patchCard) return;
        try {
          await this.channel.patchCard(
            event.messageId,
            buildNoticeCard(
              "操作失败",
              toSafeCardErrorMessage(error, this.failureReply),
              "red",
            ),
          );
        } catch (patchError) {
          this.safeLog(
            "warn",
            "FEISHU_CARD_PATCH_FAILED",
            "异步更新飞书卡片失败",
            {
              messageId: event.messageId,
              chatId: event.chatId,
              ...errorMetadata(patchError),
            },
            sensitiveValues,
          );
        }
      })
      .finally(() => {
        this.inFlightCardTasks.delete(backgroundTask);
      });
    this.inFlightCardTasks.add(backgroundTask);

    return {
      toast: {
        type: "info",
        content: "正在处理，请稍候...",
      },
      card: {
        type: "raw",
        data: buildProcessingCard("正在处理请求，请稍候..."),
      },
    };
  };

  private async processMessage(
    message: NormalizedMessage,
    sensitiveValues: readonly string[],
  ): Promise<void> {
    const resolvedName = await this.resolveDisplayName(
      message.senderId,
      message.chatId,
      message.senderName,
    );
    const context: FeishuCommandContext = {
      platform: "feishu",
      userId: message.senderId,
      userName: resolvedName,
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

    let normalizedText = normalizeInboundMessageText(
      message.content,
      message.rawContentType,
    );

    if (
      message.replyToMessageId
      && this.channel.getMessageText
      && shouldResolveQuotedMessageForText(normalizedText)
    ) {
      const quoted = await this.channel.getMessageText(message.replyToMessageId).catch(() => undefined);
      const quotedTrimmed = nonEmptyString(quoted);
      if (quotedTrimmed) {
        normalizedText = mergeQuotedMessageText(normalizedText, quotedTrimmed);
      }
    }

    if (this.reactOnReceive && this.channel.addReaction && normalizedText.length > 0) {
      void this.channel.addReaction(message.messageId, "EYES").catch(() => undefined);
    }

    let pendingMessageId: string | undefined;
    if (this.pendingCardForMessage && this.channel.patchCard) {
      let pendingCard: FeishuCard2 | null = null;
      try {
        pendingCard = this.pendingCardForMessage(normalizedText);
      } catch {
        pendingCard = null;
      }
      if (pendingCard) {
        try {
          const sent = await this.channel.send(
            message.chatId,
            { card: pendingCard },
            this.replySendOptions(message.messageId),
          );
          pendingMessageId = sent.messageId;
        } catch {
          pendingMessageId = undefined;
        }
      }
    }

    let reply: FeishuOutboundReply;
    try {
      const result = await this.handler(normalizedText, context);
      reply = normalizeOutboundReply(result);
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
      reply = { kind: "text", text: this.failureReply };
    }

    if (reply.kind === "text" && reply.text.trim().length === 0) {
      this.safeLog(
        "warn",
        "FEISHU_COMMAND_EMPTY_REPLY",
        "命令处理器未返回可发送的文本",
        { messageId: message.messageId },
        sensitiveValues,
      );
      return;
    }

    if (pendingMessageId && this.channel.patchCard) {
      try {
        const finalCard = reply.kind === "card"
          ? reply.card
          : buildNoticeCard("提示", reply.text, "orange");
        await this.patchCardWithRetry(pendingMessageId, finalCard);
        this.notifyOutboundMessageSent(message.chatId, pendingMessageId, "card", normalizedText);
        this.safeLog(
          "info",
          "FEISHU_REPLY_SENT",
          "飞书机器人回复已发送",
          { messageId: message.messageId, replyKind: "card" },
          sensitiveValues,
        );
        return;
      } catch (error) {
        this.safeLog(
          "warn",
          "FEISHU_CARD_PATCH_FAILED",
          "更新占位飞书卡片失败，回退为新消息回复",
          {
            messageId: message.messageId,
            chatId: message.chatId,
            ...errorMetadata(error),
          },
          sensitiveValues,
        );
        if (this.channel.deleteMessage) {
          await this.channel.deleteMessage(pendingMessageId).catch(() => undefined);
        }
      }
    }

    try {
      const sentMessageId = await this.sendOutboundReply(message, reply, sensitiveValues);
      if (sentMessageId) {
        this.notifyOutboundMessageSent(message.chatId, sentMessageId, reply.kind, normalizedText);
      }
      this.safeLog(
        "info",
        "FEISHU_REPLY_SENT",
        "飞书机器人回复已发送",
        { messageId: message.messageId, replyKind: reply.kind },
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

  private readonly onWelcome = (event: FeishuWelcomeEvent): void => {
    if (!this.acceptingMessages || !this.welcomeHandler) return;
    const chatId = nonEmptyString(event.chatId);
    if (!chatId) return;
    const now = this.now();
    const dedupeKey = `${event.kind}:${chatId}`;
    const lastSentAt = this.seenWelcomeChats.get(dedupeKey);
    if (lastSentAt !== undefined && now - lastSentAt < 60_000) return;
    this.seenWelcomeChats.set(dedupeKey, now);
    if (this.seenWelcomeChats.size > 500) {
      const oldest = this.seenWelcomeChats.keys().next().value;
      if (oldest !== undefined) this.seenWelcomeChats.delete(oldest);
    }

    const task = (async () => {
      try {
        const result = await this.welcomeHandler!(event);
        if (!result) return;
        const reply = normalizeOutboundReply(result);
        if (reply.kind === "card") {
          await this.sendCardToChat(chatId, reply.card, reply.fallbackText);
        } else if (reply.text.trim().length > 0) {
          await this.channel.send(chatId, { text: reply.text });
        }
        this.safeLog(
          "info",
          "FEISHU_WELCOME_SENT",
          "已发送飞书欢迎引导卡片",
          { chatId, kind: event.kind },
          compactSensitiveValues(chatId, event.operatorId),
        );
      } catch (error) {
        this.safeLog(
          "warn",
          "FEISHU_WELCOME_FAILED",
          "发送飞书欢迎卡片失败",
          { chatId, kind: event.kind, ...errorMetadata(error) },
          compactSensitiveValues(chatId, event.operatorId),
        );
      }
    })().finally(() => {
      this.inFlightCardTasks.delete(task);
    });
    this.inFlightCardTasks.add(task);
  };

  private readonly onBotMenu = (event: FeishuBotMenuEvent): void => {
    if (!this.acceptingMessages || !this.botMenuHandler) return;
    const eventKey = nonEmptyString(event.eventKey);
    const operatorId = nonEmptyString(event.operatorId);
    if (!eventKey || !operatorId) return;
    const sensitiveValues = compactSensitiveValues(event.chatId, operatorId, event.operatorName);

    const task = (async () => {
      try {
        const resolvedName = await this.resolveDisplayName(
          operatorId,
          event.chatId ?? "",
          event.operatorName,
        );
        const context: FeishuCommandContext = {
          platform: "feishu",
          userId: operatorId,
          userName: resolvedName,
          conversationId: qualifyFeishuConversationId(event.chatId ?? operatorId),
        };
        this.safeLog(
          "info",
          "FEISHU_BOT_MENU_PROCESSING",
          "开始处理飞书机器人菜单事件",
          { eventKey, openId: operatorId },
          sensitiveValues,
        );
        const result = await this.botMenuHandler!(event, context);
        if (!result) return;
        const reply = normalizeOutboundReply(result);
        if (event.chatId) {
          if (reply.kind === "card") {
            const sentId = await this.sendCardToChat(event.chatId, reply.card, reply.fallbackText);
            if (sentId) this.notifyOutboundMessageSent(event.chatId, sentId, "card", eventKey);
          } else if (reply.text.trim().length > 0) {
            await this.channel.send(event.chatId, { text: reply.text });
          }
        } else if (this.channel.sendToUser) {
          if (reply.kind === "card") {
            const sent = await this.channel
              .sendToUser(operatorId, { card: reply.card })
              .catch(async () => {
                if (reply.fallbackText.trim().length > 0) {
                  await this.channel.sendToUser!(operatorId, { text: reply.fallbackText });
                }
                return undefined;
              });
            if (sent?.messageId) {
              this.notifyOutboundMessageSent(operatorId, sent.messageId, "card", eventKey);
            }
          } else if (reply.text.trim().length > 0) {
            await this.channel.sendToUser(operatorId, { text: reply.text });
          }
        }
      } catch (error) {
        this.safeLog(
          "warn",
          "FEISHU_BOT_MENU_FAILED",
          "处理飞书机器人菜单事件失败",
          { eventKey, openId: operatorId, ...errorMetadata(error) },
          sensitiveValues,
        );
      }
    })().finally(() => {
      this.inFlightCardTasks.delete(task);
    });
    this.inFlightCardTasks.add(task);
  };

  private readonly onReaction = (event: FeishuReactionEvent): void => {
    if (!this.acceptingMessages || !this.reactionHandler) return;
    const messageId = nonEmptyString(event.messageId);
    const operatorId = nonEmptyString(event.operatorId);
    const emojiType = nonEmptyString(event.emojiType);
    if (!messageId || !operatorId || !emojiType) return;
    const sensitiveValues = compactSensitiveValues(messageId, event.chatId, operatorId);

    const task = (async () => {
      try {
        const resolvedName = await this.resolveDisplayName(
          operatorId,
          event.chatId ?? "",
          event.operatorName,
        );
        const context: FeishuCommandContext = {
          platform: "feishu",
          userId: operatorId,
          userName: resolvedName,
          conversationId: qualifyFeishuConversationId(event.chatId ?? messageId),
          messageId,
        };
        this.safeLog(
          "info",
          "FEISHU_REACTION_PROCESSING",
          "开始处理飞书消息表情回应",
          { messageId, emojiType, openId: operatorId },
          sensitiveValues,
        );
        const result = await this.reactionHandler!(event, context);
        if (!result) return;
        const reply = normalizeOutboundReply(result);
        const targetChatId = nonEmptyString(event.chatId);
        if (targetChatId) {
          if (reply.kind === "card") {
            await this.sendCardToChat(targetChatId, reply.card, reply.fallbackText, {
              replyToMessageId: messageId,
            });
          } else if (reply.text.trim().length > 0) {
            await this.channel.send(
              targetChatId,
              { text: reply.text },
              this.replySendOptions(messageId),
            );
          }
        }
      } catch (error) {
        this.safeLog(
          "warn",
          "FEISHU_REACTION_FAILED",
          "处理飞书表情回应失败",
          { messageId, emojiType, ...errorMetadata(error) },
          sensitiveValues,
        );
      }
    })().finally(() => {
      this.inFlightCardTasks.delete(task);
    });
    this.inFlightCardTasks.add(task);
  };

  private notifyOutboundMessageSent(
    chatId: string,
    messageId: string,
    replyKind: FeishuOutboundReply["kind"],
    rawText: string,
  ): void {
    if (!this.onOutboundMessageSent) return;
    try {
      this.onOutboundMessageSent({ chatId, messageId, replyKind, rawText });
    } catch {
      // Never disrupt reply flow on tracking hook error.
    }
  }

  private async patchCardWithRetry(messageId: string, card: FeishuCard2): Promise<void> {
    if (!this.channel.patchCard) return;
    try {
      await this.channel.patchCard(messageId, card);
    } catch {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, CARD_PATCH_RETRY_DELAY_MS);
        timer.unref?.();
      });
      await this.channel.patchCard(messageId, card);
    }
  }

  private replySendOptions(messageId: string): SendOptions {
    return this.replyInThread
      ? { replyTo: messageId, replyInThread: true }
      : { replyTo: messageId };
  }

  private async sendOutboundReply(
    message: Pick<NormalizedMessage, "chatId" | "messageId">,
    reply: FeishuOutboundReply,
    sensitiveValues: readonly string[],
  ): Promise<string | undefined> {
    if (reply.kind === "text") {
      return this.sendReply(message, reply.text);
    }

    try {
      const sent = await this.channel.send(
        message.chatId,
        { card: reply.card },
        this.replySendOptions(message.messageId),
      );
      return sent.messageId;
    } catch (error) {
      this.safeLog(
        "warn",
        "FEISHU_CARD_SEND_FALLBACK",
        "发送飞书卡片失败，降级为纯文本回复",
        {
          messageId: message.messageId,
          chatId: message.chatId,
          ...errorMetadata(error),
        },
        sensitiveValues,
      );
      if (reply.fallbackText.trim().length > 0) {
        return this.sendReply(message, reply.fallbackText);
      }
      return undefined;
    }
  }

  private async sendReply(
    message: Pick<NormalizedMessage, "chatId" | "messageId">,
    text: string,
  ): Promise<string | undefined> {
    const sent = await this.channel.send(
      message.chatId,
      { text },
      this.replySendOptions(message.messageId),
    );
    return sent.messageId;
  }

  private rememberUserName(userId: string, userName: string | undefined): void {
    const normalizedId = nonEmptyString(userId);
    const normalizedName = nonEmptyString(userName);
    if (!normalizedId || !normalizedName) return;

    this.userNames.delete(normalizedId);
    this.userNames.set(normalizedId, normalizedName);
    while (this.userNames.size > DEFAULT_MAX_REMEMBERED_USER_NAMES) {
      const oldest = this.userNames.keys().next().value;
      if (oldest === undefined) break;
      this.userNames.delete(oldest);
    }
  }

  private async resolveDisplayName(
    openId: string,
    chatId: string,
    providedName?: string,
  ): Promise<string> {
    const direct = nonEmptyString(providedName);
    if (direct) {
      this.rememberUserName(openId, direct);
      return direct;
    }

    const cached = this.userNames.get(openId);
    if (cached) return cached;

    if (this.channel.resolveUserName) {
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      try {
        const lookup = Promise.resolve()
          .then(() => this.channel.resolveUserName!(openId, chatId))
          .catch(() => undefined);
        const resolved = await Promise.race([
          lookup,
          new Promise<undefined>((resolve) => {
            timeoutHandle = setTimeout(
              () => resolve(undefined),
              DEFAULT_USER_NAME_LOOKUP_TIMEOUT_MS,
            );
            timeoutHandle.unref?.();
          }),
        ]);
        const normalized = nonEmptyString(resolved);
        if (normalized) {
          this.rememberUserName(openId, normalized);
          return normalized;
        }
      } finally {
        if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      }
    }

    return "飞书群友";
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
    const task: Promise<void> = this.sendReply(message, this.busyReply)
      .then(() => undefined)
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

function normalizeOutboundReply(result: FeishuMessageResult): FeishuOutboundReply {
  if (typeof result === "string") {
    return { kind: "text", text: result };
  }
  return result;
}

function serializeSendInput(input: SendInput): { msgType: string; content: unknown } {
  if ("card" in input) {
    return { msgType: "interactive", content: input.card };
  }
  if ("text" in input) {
    return { msgType: "text", content: { text: input.text } };
  }
  if ("markdown" in input) {
    return { msgType: "text", content: { text: input.markdown } };
  }
  if ("post" in input) {
    return { msgType: "post", content: input.post };
  }
  throw new Error("Unsupported Feishu SendInput shape");
}

function isReplyTargetGoneError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const raw = error as {
    status?: unknown;
    code?: unknown;
    response?: { status?: unknown; data?: { code?: unknown } };
    data?: { code?: unknown };
  };
  const status = raw.response?.status ?? raw.status;
  const code = raw.response?.data?.code ?? raw.data?.code ?? raw.code;
  return status === 404 || code === 230020 || code === 230017;
}

function toSafeCardErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof UserVisibleError) return error.message;
  return fallback;
}

function isValidNormalizedMessage(
  message: NormalizedMessage,
): boolean {
  if (
    !message
    || !nonEmptyString(message.messageId)
    || !nonEmptyString(message.chatId)
    || (message.chatType !== "p2p" && message.chatType !== "group")
    || !nonEmptyString(message.senderId)
  ) {
    return false;
  }
  if (nonEmptyString(message.content)) return true;
  // A bare "@bot" text/post mention strips down to empty content; allow it so the
  // command layer can reply with the interactive help card.
  return (
    (message.rawContentType === "text" || message.rawContentType === "post")
    && message.mentionedBot === true
  );
}

const KNOWN_MUSIC_HOST_PATTERN = /(?:open\.spotify\.com|spotify\.link|music\.163\.com|y\.music\.163\.com|163cn\.tv|163cn\.link|y\.qq\.com|i\.y\.qq\.com|c6\.y\.qq\.com|music\.apple\.com|kugou\.com|t\d\.kugou\.com|kuwo\.cn|bilibili\.com|b23\.tv|music\.youtube\.com|youtu\.be|youtube\.com)/i;

function isSupportedMusicLink(url: string): boolean {
  return isMusicTrackReference(url) || containsMusicShareUrl(url) || KNOWN_MUSIC_HOST_PATTERN.test(url);
}

function normalizeInboundMessageText(content: string, rawContentType: string): string {
  const trimmed = content.trim();
  if (rawContentType !== "post") return trimmed;
  // SDK normalizes Feishu `post` rich-text `a` nodes as `[label](href)`.
  // Unwrap supported music URLs (all 8 platforms + short links) directly so
  // link parsing works seamlessly, and keep plain labels for non-music links.
  const unwrapped = trimmed.replace(
    /\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g,
    (_full, label: string, href: string) => {
      if (isSupportedMusicLink(href)) {
        return href;
      }
      return label.trim() || href;
    },
  );
  return unwrapped.replace(/\s+/g, " ").trim();
}

function shouldResolveQuotedMessageForText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return /^(?:点歌|来一首|来首|播放|搜索|搜歌|点这首|放这首|来这首)$/i.test(trimmed);
}

function mergeQuotedMessageText(commandText: string, quotedText: string): string {
  const trimmed = commandText.trim();
  if (/^(?:搜索|搜歌)$/i.test(trimmed)) {
    return `搜索 ${quotedText}`;
  }
  return `点歌 ${quotedText}`;
}

export function extractTextFromRawFeishuMessageBody(
  msgType: string | undefined,
  rawContent: string | undefined,
): string | undefined {
  if (!rawContent) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return nonEmptyString(rawContent);
  }
  if (!parsed || typeof parsed !== "object") return undefined;

  if (msgType === "text") {
    const text = (parsed as { text?: unknown }).text;
    return typeof text === "string" ? text.replace(/@_user_\d+\s*/g, "").trim() || undefined : undefined;
  }

  const urls: string[] = [];
  const texts: string[] = [];
  const visit = (node: unknown, depth = 0): void => {
    if (depth > 12 || node === null || node === undefined) return;
    if (typeof node === "string") {
      const value = node.trim();
      if (!value) return;
      if (isMusicTrackReference(value) || containsMusicShareUrl(value)) {
        urls.push(value);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (typeof node === "object") {
      const record = node as Record<string, unknown>;
      for (const urlKey of ["href", "url", "pc_url", "ios_url", "android_url"]) {
        const candidate = record[urlKey];
        if (typeof candidate === "string" && (isMusicTrackReference(candidate) || containsMusicShareUrl(candidate))) {
          urls.push(candidate.trim());
        }
      }
      for (const textKey of ["title", "text", "content"]) {
        const candidate = record[textKey];
        if (typeof candidate === "string") {
          const clean = candidate.replace(/@_user_\d+\s*/g, "").trim();
          if (clean) {
            if (isMusicTrackReference(clean) || containsMusicShareUrl(clean)) {
              urls.push(clean);
            } else if (clean.length <= 200) {
              texts.push(clean);
            }
          }
        }
      }
      for (const value of Object.values(record)) {
        if (typeof value === "object" && value !== null) {
          visit(value, depth + 1);
        }
      }
    }
  };
  visit(parsed);

  if (urls.length > 0) {
    return urls[0];
  }
  const combined = [...new Set(texts)].join(" ").replace(/\s+/g, " ").trim();
  return combined || undefined;
}

function enrichInteractiveShareMessage(message: NormalizedMessage, raw: unknown): NormalizedMessage {
  if (message.rawContentType !== "interactive" && message.rawContentType !== "share_chat") {
    return message;
  }
  if (nonEmptyString(message.content)) return message;
  const rawMessage = (raw as { message?: { content?: unknown; message_type?: unknown } } | null)?.message;
  const rawBody = typeof rawMessage?.content === "string" ? rawMessage.content : undefined;
  const extracted = extractTextFromRawFeishuMessageBody(message.rawContentType, rawBody);
  if (!extracted) return message;
  if (!isMusicTrackReference(extracted) && !containsMusicShareUrl(extracted)) {
    return message;
  }
  return {
    ...message,
    content: extracted,
  };
}

function extractWelcomeEvent(
  raw: unknown,
  kind: FeishuWelcomeEvent["kind"],
): FeishuWelcomeEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const chatId = nonEmptyString(record.chat_id);
  if (!chatId) return null;
  const operatorIdRecord = record.operator_id as { open_id?: unknown } | undefined;
  const operatorId = nonEmptyString(operatorIdRecord?.open_id) ?? nonEmptyString(record.operator_id);
  return {
    kind,
    chatId,
    ...(operatorId ? { operatorId } : {}),
  };
}

function extractBotMenuEvent(raw: unknown): FeishuBotMenuEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const eventKey = nonEmptyString(record.event_key);
  const operator = record.operator as {
    operator_id?: { open_id?: unknown };
    operator_name?: unknown;
  } | undefined;
  const operatorId = nonEmptyString(operator?.operator_id?.open_id);
  if (!eventKey || !operatorId) return null;
  const operatorName = nonEmptyString(operator?.operator_name);
  const chatId = nonEmptyString(record.chat_id);
  return {
    eventKey,
    operatorId,
    ...(operatorName ? { operatorName } : {}),
    ...(chatId ? { chatId } : {}),
  };
}

function extractReactionEvent(raw: unknown, botOpenId: string): FeishuReactionEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (record.operator_type === "app") return null;
  const messageId = nonEmptyString(record.message_id);
  const reactionType = record.reaction_type as { emoji_type?: unknown } | undefined;
  const emojiType = nonEmptyString(reactionType?.emoji_type);
  const userIdRecord = record.user_id as { open_id?: unknown } | undefined;
  const operatorId = nonEmptyString(userIdRecord?.open_id);
  if (!messageId || !emojiType || !operatorId || operatorId === botOpenId) return null;
  const chatId = nonEmptyString(record.chat_id);
  return {
    messageId,
    emojiType,
    operatorId,
    ...(chatId ? { chatId } : {}),
  };
}

function extractRawCardActionFields(raw: unknown): {
  formValue?: Record<string, unknown>;
  inputValue?: string;
  option?: string;
} {
  if (!raw || typeof raw !== "object") return {};
  const action = (raw as { action?: unknown }).action;
  if (!action || typeof action !== "object") return {};
  const record = action as Record<string, unknown>;
  const rawForm = record.form_value ?? record.formValue;
  const formValue = rawForm && typeof rawForm === "object" && !Array.isArray(rawForm)
    ? (rawForm as Record<string, unknown>)
    : undefined;
  const rawInput = record.input_value ?? record.inputValue;
  const inputValue = typeof rawInput === "string" ? rawInput : undefined;
  const rawOption = record.option;
  const option = typeof rawOption === "string" ? rawOption : undefined;
  return { formValue, inputValue, option };
}

function parseAllowedCoverImageUrl(value: string): string | null {
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== "https:") return null;
    if (!ALLOWED_COVER_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractSdkError(args: readonly unknown[]): Error | null {
  for (const arg of args) {
    if (arg instanceof Error) return arg;
    if (Array.isArray(arg)) {
      const nested = extractSdkError(arg);
      if (nested) return nested;
    }
  }
  const parts: string[] = [];
  for (const arg of args) {
    if (typeof arg === "string" && arg.trim()) {
      parts.push(arg.trim());
    } else if (arg && typeof arg === "object") {
      const record = arg as Record<string, unknown>;
      const code = record.code ?? (record.data as Record<string, unknown> | undefined)?.code;
      const msg = record.msg ?? record.message ?? (record.data as Record<string, unknown> | undefined)?.msg;
      if (typeof code === "number" || typeof code === "string") parts.push(`code=${String(code)}`);
      if (typeof msg === "string" && msg.trim()) parts.push(msg.trim());
    }
  }
  const summary = parts.join(" ").trim();
  return summary ? new Error(summary) : null;
}

function isFeishuPermissionError(error: unknown): boolean {
  if (!error) return false;
  if (Array.isArray(error)) {
    return error.some((item) => isFeishuPermissionError(item));
  }
  if (typeof error !== "object") return false;
  const raw = error as {
    status?: unknown;
    code?: unknown;
    msg?: unknown;
    message?: unknown;
    response?: { status?: unknown; data?: { code?: unknown; msg?: unknown } };
    data?: { code?: unknown; msg?: unknown };
  };
  const status = raw.response?.status ?? raw.status;
  const code = raw.response?.data?.code ?? raw.data?.code ?? raw.code;
  const message = String(raw.response?.data?.msg ?? raw.data?.msg ?? raw.msg ?? raw.message ?? "");
  return (
    status === 403
    || code === 99991672
    || code === 99991671
    || code === 99991668
    || code === 99991663
    || /permission|scope|authority/i.test(message)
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

function toAxiosProxyConfig(proxyUrl: string | undefined): AxiosProxyConfig | undefined {
  const trimmed = proxyUrl?.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    const auth = url.username
      ? {
          username: decodeURIComponent(url.username),
          password: decodeURIComponent(url.password),
        }
      : undefined;
    return {
      protocol: url.protocol.slice(0, -1),
      host: url.hostname,
      port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
      auth,
    };
  } catch {
    return undefined;
  }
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
