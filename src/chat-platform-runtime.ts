import {
  type ChatCommandContext,
  type ChatConnectionState,
  type ChatMessageHandler,
  type ChatPlatform,
  type ChatPlatformBot,
} from "./chat-platform.js";
import {
  DingTalkBot,
  type DingTalkBotLogger,
} from "./dingtalk-bot.js";
import {
  FeishuBot,
  type FeishuBotLogger,
  type FeishuBotMenuHandler,
  type FeishuCardActionHandler,
  type FeishuMessageHandler,
  type FeishuReactionHandler,
  type FeishuWelcomeHandler,
} from "./feishu-bot.js";
import type { FeishuCard2, FeishuOutboundReply } from "./feishu-cards.js";
import {
  WeComBot,
  type WeComBotLogger,
  type WeComCardActionHandler,
  type WeComMessageHandler,
} from "./wecom-bot.js";

export interface ChatPlatformRuntimeConfiguration {
  activeChatPlatform: ChatPlatform | null;
  dingtalk: {
    clientId: string | null;
    clientSecret: string | null;
    maxQueuedMessages: number;
    busyReplyCooldownMs: number;
  };
  feishu: {
    appId: string | null;
    appSecret: string | null;
    maxQueuedMessages: number;
    busyReplyCooldownMs: number;
    requireMention: boolean;
    allowDirectMessages: boolean;
    replyInThread?: boolean;
    reactOnReceive?: boolean;
  };
  wecom?: {
    botId: string | null;
    secret: string | null;
    maxQueuedMessages: number;
    busyReplyCooldownMs: number;
    allowDirectMessages: boolean;
  };
}

export interface ChatPlatformStatusView extends ChatConnectionState {
  platform: ChatPlatform;
  configured: boolean;
  active: boolean;
}

export interface ActiveChatPlatformState {
  platform: ChatPlatform;
  state: ChatConnectionState;
}

export interface ChatPlatformRuntimeLogger {
  info(event: { eventCode: string; platform?: ChatPlatform; [key: string]: unknown }): void;
  warn(event: { eventCode: string; platform?: ChatPlatform; [key: string]: unknown }): void;
  error(event: { eventCode: string; platform?: ChatPlatform; [key: string]: unknown }): void;
}

export interface ChatPlatformRuntimeOptions {
  handler: ChatMessageHandler;
  dingtalkMessageHandler?: import("./dingtalk-bot.js").DingTalkMessageHandler;
  feishuMessageHandler?: FeishuMessageHandler;
  feishuCardActionHandler?: FeishuCardActionHandler;
  feishuWelcomeHandler?: FeishuWelcomeHandler;
  feishuBotMenuHandler?: FeishuBotMenuHandler;
  feishuReactionHandler?: FeishuReactionHandler;
  feishuOnOutboundMessageSent?: (info: {
    chatId: string;
    messageId: string;
    replyKind: FeishuOutboundReply["kind"];
    rawText: string;
  }) => void;
  feishuPendingCardForMessage?: (rawText: string) => FeishuCard2 | null;
  feishuReplyInThread?: boolean;
  feishuReactOnReceive?: boolean;
  feishuCoverProxyUrl?: string | (() => string | undefined);
  wecomMessageHandler?: WeComMessageHandler;
  wecomCardActionHandler?: WeComCardActionHandler;
  wecomPendingTextForMessage?: (rawText: string) => string | null;
  dingtalkLogger?: DingTalkBotLogger;
  feishuLogger?: FeishuBotLogger;
  wecomLogger?: WeComBotLogger;
  logger?: ChatPlatformRuntimeLogger;
  botFactory?: (
    platform: ChatPlatform,
    configuration: ChatPlatformRuntimeConfiguration,
    handler: ChatMessageHandler,
  ) => ChatPlatformBot;
}

export class ChatPlatformRuntime {
  private readonly handler: ChatMessageHandler;
  private readonly logger: ChatPlatformRuntimeLogger;
  private readonly botFactory: NonNullable<ChatPlatformRuntimeOptions["botFactory"]>;
  private activeBot?: ChatPlatformBot;
  private activeFingerprint?: string;
  private operationTail: Promise<unknown> = Promise.resolve();

  constructor(options: ChatPlatformRuntimeOptions) {
    this.handler = options.handler;
    this.logger = options.logger ?? defaultLogger;
    this.botFactory = options.botFactory ?? ((platform, configuration, handler) => {
      if (platform === "dingtalk") {
        const settings = configuration.dingtalk;
        const isProductionHandler = handler === options.handler;
        return new DingTalkBot({
          clientId: settings.clientId ?? "",
          clientSecret: settings.clientSecret ?? "",
          maxQueuedMessages: settings.maxQueuedMessages,
          busyReplyCooldownMs: settings.busyReplyCooldownMs,
          handler: isProductionHandler && options.dingtalkMessageHandler
            ? options.dingtalkMessageHandler
            : handler,
          logger: options.dingtalkLogger,
        });
      }
      if (platform === "wecom") {
        const settings = configuration.wecom ?? {
          botId: null,
          secret: null,
          maxQueuedMessages: 100,
          busyReplyCooldownMs: 60_000,
          allowDirectMessages: true,
        };
        const isProductionHandler = handler === options.handler;
        return new WeComBot({
          botId: settings.botId ?? "",
          secret: settings.secret ?? "",
          maxQueuedMessages: settings.maxQueuedMessages,
          busyReplyCooldownMs: settings.busyReplyCooldownMs,
          allowDirectMessages: settings.allowDirectMessages,
          pendingTextForMessage: isProductionHandler
            ? options.wecomPendingTextForMessage
            : undefined,
          handler: isProductionHandler && options.wecomMessageHandler
            ? options.wecomMessageHandler
            : handler,
          cardActionHandler: isProductionHandler ? options.wecomCardActionHandler : undefined,
          logger: options.wecomLogger,
        });
      }
      const settings = configuration.feishu;
      const isProductionHandler = handler === options.handler;
      return new FeishuBot({
        appId: settings.appId ?? "",
        appSecret: settings.appSecret ?? "",
        maxQueuedMessages: settings.maxQueuedMessages,
        busyReplyCooldownMs: settings.busyReplyCooldownMs,
        requireMention: settings.requireMention,
        allowDirectMessages: settings.allowDirectMessages,
        replyInThread: settings.replyInThread ?? options.feishuReplyInThread,
        reactOnReceive: settings.reactOnReceive ?? options.feishuReactOnReceive,
        coverProxyUrl: options.feishuCoverProxyUrl,
        pendingCardForMessage: isProductionHandler
          ? options.feishuPendingCardForMessage
          : undefined,
        handler: isProductionHandler && options.feishuMessageHandler
          ? options.feishuMessageHandler
          : handler,
        cardActionHandler: isProductionHandler ? options.feishuCardActionHandler : undefined,
        welcomeHandler: isProductionHandler ? options.feishuWelcomeHandler : undefined,
        botMenuHandler: isProductionHandler ? options.feishuBotMenuHandler : undefined,
        reactionHandler: isProductionHandler ? options.feishuReactionHandler : undefined,
        onOutboundMessageSent: isProductionHandler ? options.feishuOnOutboundMessageSent : undefined,
        logger: options.feishuLogger,
      });
    });
  }

  get activePlatform(): ChatPlatform | null {
    return this.activeBot?.platform ?? null;
  }

  canUploadFeishuCoverImages(): boolean {
    return this.activeBot instanceof FeishuBot
      ? this.activeBot.canUploadCoverImage()
      : false;
  }

  async uploadFeishuCoverImage(imageUrl: string): Promise<string | undefined> {
    if (this.activeBot instanceof FeishuBot) {
      return this.activeBot.uploadCoverImage(imageUrl);
    }
    return undefined;
  }

  async sendFeishuCard(
    chatId: string,
    card: FeishuCard2,
    fallbackText: string,
    options?: { replyToMessageId?: string; replyInThread?: boolean },
  ): Promise<string | undefined> {
    if (this.activeBot instanceof FeishuBot) {
      return this.activeBot.sendCardToChat(chatId, card, fallbackText, options);
    }
    return undefined;
  }

  async patchFeishuCard(
    messageId: string,
    card: FeishuCard2,
  ): Promise<"patched" | "not_found" | "failed"> {
    if (this.activeBot instanceof FeishuBot) {
      return this.activeBot.patchCardInChat(messageId, card);
    }
    return "failed";
  }

  async sendWeComMarkdown(chatId: string, content: string): Promise<void> {
    if (this.activeBot instanceof WeComBot) {
      await this.activeBot.sendMarkdownToChat(chatId, content);
    }
  }

  getActiveState(): ActiveChatPlatformState | undefined {
    const bot = this.activeBot;
    if (!bot) return undefined;
    return { platform: bot.platform, state: bot.connectionState };
  }

  getPlatformStates(
    configuration: ChatPlatformRuntimeConfiguration,
  ): ChatPlatformStatusView[] {
    return (["dingtalk", "feishu", "wecom"] as const).map((platform) => {
      const bot = this.activeBot?.platform === platform ? this.activeBot : undefined;
      const state = bot?.connectionState ?? stoppedState();
      return {
        platform,
        configured: isConfigured(platform, configuration),
        active: Boolean(bot),
        ...state,
      };
    });
  }

  async activate(
    platform: ChatPlatform,
    configuration: ChatPlatformRuntimeConfiguration,
  ): Promise<ChatPlatformStatusView> {
    return this.serialized(async () => {
      assertConfigured(platform, configuration);
      const fingerprint = configurationFingerprint(platform, configuration);
      const activeState = this.activeBot?.connectionState;
      if (
        this.activeBot?.platform === platform
        && this.activeFingerprint === fingerprint
        && this.activeBot.isRunning
        && activeState?.status !== "disconnected"
        && activeState?.status !== "stopped"
      ) {
        return {
          platform,
          configured: true,
          active: true,
          ...this.activeBot.connectionState,
        };
      }

      const candidate = this.botFactory(platform, configuration, this.handler);
      try {
        await candidate.start();
      } catch (error) {
        await stopQuietly(candidate);
        this.logger.error({
          eventCode: "CHAT_PLATFORM_ACTIVATION_FAILED",
          platform,
          errorCode: errorCodeFor(error),
        });
        throw error;
      }

      const previous = this.activeBot;
      this.activeBot = candidate;
      this.activeFingerprint = fingerprint;
      this.logger.info({
        eventCode: "CHAT_PLATFORM_ACTIVATED",
        platform,
        previousPlatform: previous?.platform,
      });

      if (previous && previous !== candidate) {
        try {
          await previous.stop();
        } catch (error) {
          this.logger.warn({
            eventCode: "CHAT_PLATFORM_PREVIOUS_STOP_FAILED",
            platform: previous.platform,
            errorCode: errorCodeFor(error),
          });
        }
      }

      return {
        platform,
        configured: true,
        active: true,
        ...candidate.connectionState,
      };
    });
  }

  async activateConfigured(
    configuration: ChatPlatformRuntimeConfiguration,
  ): Promise<ChatPlatformStatusView | undefined> {
    const platform = configuration.activeChatPlatform;
    if (!platform) {
      await this.deactivate();
      return undefined;
    }
    return this.activate(platform, configuration);
  }

  async test(
    platform: ChatPlatform,
    configuration: ChatPlatformRuntimeConfiguration,
  ): Promise<ChatConnectionState> {
    return this.serialized(async () => {
      assertConfigured(platform, configuration);
      const candidate = this.botFactory(
        platform,
        configuration,
        async (_rawText: string, _context: ChatCommandContext) => "连接测试进行中，请稍后重试点歌。",
      );
      try {
        await candidate.start();
        return candidate.connectionState;
      } finally {
        await stopQuietly(candidate);
      }
    });
  }

  async deactivate(): Promise<void> {
    await this.serialized(async () => {
      const bot = this.activeBot;
      this.activeBot = undefined;
      this.activeFingerprint = undefined;
      if (!bot) return;
      await bot.stop();
      this.logger.info({
        eventCode: "CHAT_PLATFORM_DEACTIVATED",
        platform: bot.platform,
      });
    });
  }

  async stop(): Promise<void> {
    await this.deactivate();
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.operationTail.then(operation, operation);
    this.operationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function isConfigured(
  platform: ChatPlatform,
  configuration: ChatPlatformRuntimeConfiguration,
): boolean {
  if (platform === "dingtalk") {
    return Boolean(
      configuration.dingtalk.clientId?.trim()
      && configuration.dingtalk.clientSecret?.trim(),
    );
  }
  if (platform === "wecom") {
    return Boolean(
      configuration.wecom?.botId?.trim()
      && configuration.wecom?.secret?.trim(),
    );
  }
  return Boolean(
    configuration.feishu.appId?.trim()
    && configuration.feishu.appSecret?.trim(),
  );
}

function assertConfigured(
  platform: ChatPlatform,
  configuration: ChatPlatformRuntimeConfiguration,
): void {
  if (isConfigured(platform, configuration)) return;
  const label = platform === "dingtalk"
    ? "钉钉"
    : platform === "wecom"
      ? "企业微信"
      : "飞书";
  const error = new Error(`${label}机器人凭据尚未完整配置。`);
  error.name = "ChatPlatformConfigurationError";
  throw error;
}

function configurationFingerprint(
  platform: ChatPlatform,
  configuration: ChatPlatformRuntimeConfiguration,
): string {
  const value = platform === "dingtalk"
    ? configuration.dingtalk
    : platform === "wecom"
      ? configuration.wecom
      : configuration.feishu;
  return JSON.stringify(value);
}

function stoppedState(): ChatConnectionState {
  return {
    connected: false,
    reconnecting: false,
    queuedMessages: 0,
    droppedMessages: 0,
    status: "stopped",
  };
}

async function stopQuietly(bot: ChatPlatformBot): Promise<void> {
  try {
    await bot.stop();
  } catch {
    // The connection test/failed candidate must never replace the live bot.
  }
}

function errorCodeFor(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return error instanceof Error && error.name ? error.name : "UNKNOWN";
}

const defaultLogger: ChatPlatformRuntimeLogger = {
  info: (event) => console.info(JSON.stringify(event)),
  warn: (event) => console.warn(JSON.stringify(event)),
  error: (event) => console.error(JSON.stringify(event)),
};
