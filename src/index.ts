import {
  AdminSettingsService,
  chatConfiguration,
} from "./admin-settings-service.js";
import { AuthServer } from "./auth-server.js";
import { ChatPlatformRuntime, type ChatPlatformRuntimeLogger } from "./chat-platform-runtime.js";
import { parseCommand } from "./commands.js";
import { loadConfig, type AppConfig } from "./config.js";
import { type DingTalkBotLogger, type DingTalkLogMetadata } from "./dingtalk-bot.js";
import { toDingTalkOutboundReply } from "./dingtalk-replies.js";
import { UserVisibleError, userMessage } from "./errors.js";
import {
  type FeishuBotLogger,
  type FeishuCardActionContext,
  type FeishuLogMetadata,
} from "./feishu-bot.js";
import {
  buildAutomationCard,
  buildBatchQueuedCard,
  buildCancelledCard,
  buildCurrentCard,
  buildDailySummaryCard,
  buildDevicesCard,
  buildHelpCard,
  buildLeaderboardCard,
  buildLiveRadioCard,
  buildLyricsCard,
  buildMineCard,
  buildNotFoundCard,
  buildNoticeCard,
  buildNowPlayingAnnouncementCard,
  buildQueueCard,
  buildQueuedCard,
  buildSearchResultsCard,
  buildSearchingCard,
  buildSkipVoteCard,
  buildStatusCard,
  buildWelcomeCard,
  collectReplyCoverImageUrls,
  coverImageUrlForItem,
  formatDailySummaryMarkdown,
  parseFeishuCardAction,
  toFeishuOutboundReply,
  type CoverImageKeyMap,
  type FeishuCardCallbackResponse,
} from "./feishu-cards.js";
import { FeishuLiveRadioManager } from "./feishu-live-radio.js";
import type { JukeboxReply } from "./jukebox-reply.js";
import { JukeboxService, trackLabel } from "./jukebox-service.js";
import { LyricsService } from "./lyrics-service.js";
import { MusicCatalogRouter } from "./music-catalog-router.js";
import {
  OfficeAutomationRunner,
  OfficeAutomationStore,
} from "./office-automation.js";
import { RequestLedger } from "./request-ledger.js";
import {
  runtimeSettingsEnvironmentFromProcessEnv,
  type RuntimeSettings,
} from "./runtime-settings.js";
import { SettingsStore } from "./settings-store.js";
import { SpotifyRuntime } from "./spotify-runtime.js";
import { JsonlStructuredLogger, type StructuredLogLevel } from "./structured-logger.js";
import { SpotifyTokenStore } from "./token-store.js";
import type { WeComBotLogger, WeComCardActionContext, WeComLogMetadata } from "./wecom-bot.js";
import {
  buildWeComBatchQueuedCard,
  buildWeComCurrentCard,
  buildWeComNoticeCard,
  buildWeComQueueCard,
  buildWeComQueuedCard,
  buildWeComSearchCard,
  buildWeComSkipConfirmCard,
  parseWeComCardActionKey,
  toWeComCardOutboundReply,
} from "./wecom-cards.js";
import { toWeComOutboundReply } from "./wecom-replies.js";

let fatalLogger: JsonlStructuredLogger | undefined;
const APP_VERSION = "0.1.0";

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  const config = loadConfig();
  const runtime = config.runtime ?? {
    releaseId: "dev",
    logDir: ".runtime/logs",
    logMaxFileBytes: 10 * 1024 * 1024,
    logRetentionDays: 14,
    logMaxTotalBytes: 200 * 1024 * 1024,
  };
  const loggerFor = (component: string): JsonlStructuredLogger => new JsonlStructuredLogger({
    component,
    releaseId: runtime.releaseId,
    logDir: runtime.logDir,
    maxFileBytes: runtime.logMaxFileBytes,
    retentionDays: runtime.logRetentionDays,
    maxTotalBytes: runtime.logMaxTotalBytes,
  });
  const appLogger = loggerFor("app");
  const spotifyLogger = loggerFor("spotify");
  const ledgerLogger = loggerFor("ledger");
  const dingTalkStructuredLogger = loggerFor("dingtalk");
  const feishuStructuredLogger = loggerFor("feishu");
  const wecomStructuredLogger = loggerFor("wecom");
  fatalLogger = appLogger;
  installSafeConsoleBridge(appLogger);

  const settingsEnvironment = runtimeSettingsEnvironmentFromProcessEnv();
  const settingsStore = new SettingsStore(config.dataDir, {
    environment: settingsEnvironment,
  });
  await settingsStore.initialize();
  let effectiveSettings = await settingsStore.resolveForRuntime();
  const feishuAdministration = { adminUserIds: new Set<string>() };
  const wecomAdministration = { adminUserIds: new Set<string>() };
  applyResolvedConfiguration(config, feishuAdministration, wecomAdministration, effectiveSettings);

  const spotify = new SpotifyRuntime(
    config.spotify,
    new SpotifyTokenStore(config.dataDir),
    { logger: spotifyLogger },
  );
  const ledger = new RequestLedger(config.dataDir, config.policy, {
    logger: {
      error: (event) => ledgerLogger.error({ ...event }),
      info: (event) => ledgerLogger.info({ ...event }),
    },
  });
  const automationStore = new OfficeAutomationStore(config.dataDir);
  await Promise.all([spotify.initialize(), ledger.initialize(), automationStore.initialize()]);

  let chatRuntime: ChatPlatformRuntime | undefined;
  let automationRunnerRef: OfficeAutomationRunner | undefined;
  const lyricsService = new LyricsService({
    proxyUrl: () => config.spotify.proxyUrl,
  });
  const catalog = new MusicCatalogRouter(spotify, {
    proxyUrl: () => config.spotify.proxyUrl,
  });
  const jukebox = new JukeboxService(spotify, ledger, {
    policy: config.policy,
    dingtalk: config.dingtalk,
    feishu: feishuAdministration,
    wecom: wecomAdministration,
  }, {
    catalog,
    getChatState: () => chatRuntime?.getActiveState(),
    getBlockedTerms: () => automationStore.getCurrentSettings().blockedTerms,
    lyricsService,
    automationStore,
    automationRunner: {
      skipTodayAutoPause: (now) => automationRunnerRef?.skipTodayAutoPause(now),
      restoreTodayAutoPause: (now) => automationRunnerRef?.restoreTodayAutoPause(now),
      isTodayAutoPauseSkipped: (now) => automationRunnerRef?.isTodayAutoPauseSkipped(now) ?? false,
    },
  });

  const trackedInteractiveCards = new Map<string, string>();
  const trackInteractiveCard = (messageId: string | undefined, chatId: string): void => {
    const cleanMsg = messageId?.trim();
    const cleanChat = chatId.trim();
    if (!cleanMsg || !cleanChat) return;
    trackedInteractiveCards.delete(cleanMsg);
    trackedInteractiveCards.set(cleanMsg, cleanChat);
    while (trackedInteractiveCards.size > 200) {
      const oldest = trackedInteractiveCards.keys().next().value;
      if (oldest === undefined) break;
      trackedInteractiveCards.delete(oldest);
    }
  };

  const resolveFeishuCovers = (reply: JukeboxReply): Promise<CoverImageKeyMap> =>
    resolveCoverImageKeys(
      reply,
      () => chatRuntime?.canUploadFeishuCoverImages() ?? false,
      (url) => chatRuntime?.uploadFeishuCoverImage(url) ?? Promise.resolve(undefined),
    );

  const liveRadio = new FeishuLiveRadioManager({
    dataDir: config.dataDir,
    isReady: () => Boolean(
      spotify.isAuthorized()
      && chatRuntime?.activePlatform === "feishu"
      && chatRuntime.getActiveState()?.state.connected,
    ),
    getRadioSnapshot: () => jukebox.getRadioSnapshot(),
    resolveCovers: resolveFeishuCovers,
    patchCard: (messageId, card) =>
      chatRuntime?.patchFeishuCard(messageId, card) ?? Promise.resolve("failed"),
  });
  await liveRadio.initialize();

  chatRuntime = new ChatPlatformRuntime({
    dingtalkLogger: dingTalkLogger(dingTalkStructuredLogger),
    feishuLogger: feishuLogger(feishuStructuredLogger),
    wecomLogger: wecomLogger(wecomStructuredLogger),
    logger: chatRuntimeLogger(appLogger),
    feishuReplyInThread: effectiveSettings.feishu.replyInThread,
    feishuReactOnReceive: effectiveSettings.feishu.reactOnReceive,
    feishuCoverProxyUrl: () => config.spotify.proxyUrl,
    feishuPendingCardForMessage: (rawText) => {
      const command = parseCommand(rawText);
      if (command.kind === "request" || command.kind === "search" || command.kind === "playlist") {
        return buildSearchingCard(command.query);
      }
      if (
        command.kind === "unknown"
        && !/^(?:音量|volume)(?:\s|[:：]|$)/i.test(command.original)
      ) {
        return buildSearchingCard(command.original);
      }
      return null;
    },
    feishuOnOutboundMessageSent: ({ chatId, messageId, replyKind, rawText }) => {
      if (replyKind !== "card") return;
      const menuCmd = feishuMenuCommandFor(rawText);
      const command = menuCmd ?? parseCommand(rawText);
      if (command.kind === "radio") {
        liveRadio.track(chatId, messageId);
        trackInteractiveCard(messageId, chatId);
      } else if (command.kind === "current" || command.kind === "skip") {
        trackInteractiveCard(messageId, chatId);
      }
    },
    feishuWelcomeHandler: (event) => ({
      kind: "card",
      card: buildWelcomeCard(event.kind),
      fallbackText: "👋 欢迎使用 OfficeSpin 办公唱机！直接 @机器人 发送歌名或音乐链接即可点歌。",
    }),
    feishuBotMenuHandler: async (event, context) => {
      const menuCommand = feishuMenuCommandFor(event.eventKey);
      if (!menuCommand) return null;
      try {
        const reply = await jukebox.executeRich(menuCommand, context, {
          preferSearchCard: true,
          treatUnknownAsSearch: false,
        });
        const coverKeys = await resolveFeishuCovers(reply);
        if (
          reply.kind === "queued"
          || reply.kind === "batch_queued"
          || reply.kind === "skipped"
          || reply.kind === "skip_vote"
        ) {
          void liveRadio.refreshAll(true);
        }
        return toFeishuOutboundReply(reply, coverKeys);
      } catch (error) {
        return userMessage(error);
      }
    },
    feishuReactionHandler: async (event, context) => {
      const trackedChatId = liveRadio.getChatIdForMessage(event.messageId)
        ?? trackedInteractiveCards.get(event.messageId);
      if (!trackedChatId) return null;
      const reactionKind = classifyFeishuReactionEmoji(event.emojiType);
      if (!reactionKind) return null;
      if (reactionKind === "like") {
        appLogger.info({
          eventCode: "FEISHU_TRACK_REACTION_LIKE",
          emojiType: event.emojiType,
        });
        return null;
      }
      try {
        const skipReply = await jukebox.executeRich({ kind: "skip" }, {
          ...context,
          conversationId: `feishu:${trackedChatId}`,
        });
        void liveRadio.refreshAll(true);
        if (skipReply.kind === "skip_vote") {
          return {
            kind: "card",
            card: buildSkipVoteCard(skipReply),
            fallbackText: skipReply.text,
          };
        }
        return skipReply.text;
      } catch (error) {
        return userMessage(error);
      }
    },
    handler: async (rawText, context) => {
      try {
        return await jukebox.execute(parseCommand(rawText), context);
      } catch (error) {
        return userMessage(error);
      }
    },
    dingtalkMessageHandler: async (rawText, context) => {
      try {
        const reply = await jukebox.executeRich(parseCommand(rawText), context, {
          preferSearchCard: false,
          treatUnknownAsSearch: true,
        });
        return toDingTalkOutboundReply(reply);
      } catch (error) {
        return userMessage(error);
      }
    },
    wecomPendingTextForMessage: (rawText) => {
      const command = parseCommand(rawText);
      if (command.kind === "request" || command.kind === "search" || command.kind === "playlist") {
        return `🔎 正在为您检索「${command.query}」，请稍候…`;
      }
      if (
        command.kind === "unknown"
        && !/^(?:音量|volume)(?:\s|[:：]|$)/i.test(command.original)
      ) {
        return `🔎 正在为您检索「${command.original}」，请稍候…`;
      }
      return null;
    },
    wecomMessageHandler: async (rawText, context) => {
      try {
        const reply = await jukebox.executeRich(parseCommand(rawText), context, {
          preferSearchCard: true,
          treatUnknownAsSearch: true,
        });
        return toWeComCardOutboundReply(reply);
      } catch (error) {
        return userMessage(error);
      }
    },
    wecomCardActionHandler: (cardContext) =>
      handleWeComCardAction(jukebox, cardContext, wecomAdministration.adminUserIds),
    feishuMessageHandler: async (rawText, context) => {
      const command = parseCommand(rawText);
      try {
        const reply = await jukebox.executeRich(command, context, {
          preferSearchCard: true,
          treatUnknownAsSearch: true,
        });
        const coverKeys = await resolveFeishuCovers(reply);
        if (
          reply.kind === "queued"
          || reply.kind === "batch_queued"
          || reply.kind === "skipped"
          || reply.kind === "skip_vote"
        ) {
          void liveRadio.refreshAll(true);
        }
        return toFeishuOutboundReply(reply, coverKeys);
      } catch (error) {
        if (error instanceof UserVisibleError && error.code === "TRACK_NOT_FOUND") {
          const query = command.kind === "request" || command.kind === "search"
            ? command.query
            : command.kind === "unknown"
              ? command.original
              : rawText;
          return {
            kind: "card",
            card: buildNotFoundCard(query, error.message),
            fallbackText: error.message,
          };
        }
        return userMessage(error);
      }
    },
    feishuCardActionHandler: (cardContext) =>
      handleFeishuCardAction(
        jukebox,
        cardContext,
        feishuAdministration.adminUserIds,
        () => chatRuntime?.canUploadFeishuCoverImages() ?? false,
        (url) => chatRuntime?.uploadFeishuCoverImage(url) ?? Promise.resolve(undefined),
        {
          sendNewCard: async (chatId, card, fallbackText) =>
            chatRuntime?.sendFeishuCard(chatId, card, fallbackText),
          trackLiveRadio: (chatId, messageId) => {
            liveRadio.track(chatId, messageId);
            trackInteractiveCard(messageId, chatId);
          },
          trackInteractiveCard: (messageId, chatId) => trackInteractiveCard(messageId, chatId),
          notifyLiveRadioChanged: () => {
            void liveRadio.refreshAll(true);
          },
        },
      ),
  });
  const adminSettings = new AdminSettingsService({
    settingsStore,
    chatRuntime,
    environment: settingsEnvironment,
    isSpotifyAuthorized: () => spotify.isAuthorized(),
    applyRuntimeSettings: async (settings) => {
      const nextSpotifyConfiguration = spotifyConfiguration(config, settings);
      applyResolvedConfiguration(config, feishuAdministration, wecomAdministration, settings);
      effectiveSettings = settings;
      jukebox.refreshConfiguration();
      await spotify.reconfigure(nextSpotifyConfiguration);
      if (settings.activeChatPlatform === "feishu" && chatRuntime?.activePlatform === "feishu") {
        await chatRuntime.activate("feishu", chatConfiguration(settings)).catch(() => undefined);
      }
    },
    logger: {
      warn: (event) => appLogger.warn(event),
    },
    bootstrap: {
      host: config.server.host,
      port: config.server.port,
      dataDir: config.dataDir,
      logDir: runtime.logDir,
    },
    runtime: {
      appVersion: APP_VERSION,
      startedAt,
      environment: process.env.NODE_ENV ?? "production",
    },
  });
  const authServer = new AuthServer(config, spotify, {
    requestLedger: ledger,
    jukebox,
    lyricsService,
    automationStore,
    getChatState: () => chatRuntime?.getActiveState(),
    getChatPlatformStates: () => chatRuntime!.getPlatformStates(
      chatConfiguration(effectiveSettings),
    ),
    adminSettings,
    runtime: {
      releaseId: runtime.releaseId,
      startedAt,
      pid: process.pid,
    },
  });

  await authServer.start();
  try {
    await adminSettings.activateConfiguredPlatform();
  } catch (error) {
    appLogger.error({
      eventCode: "CHAT_PLATFORM_INITIAL_ACTIVATION_FAILED",
      platform: effectiveSettings.activeChatPlatform,
      errorCode: safeErrorCode(error),
    });
  }
  const controlAddress = authServer.getAddress();
  appLogger.info({
    eventCode: "APP_STARTED",
    host: controlAddress?.host ?? config.server.host,
    port: controlAddress?.port ?? config.server.port,
    spotifyAuthorized: spotify.isAuthorized(),
    activeChatPlatform: chatRuntime.activePlatform,
  });

  let lastAnnouncedKey: string | undefined;
  let announceChecking = false;
  let announceTimer: ReturnType<typeof setInterval> | undefined = setInterval(() => {
    if (announceChecking) return;
    if (!effectiveSettings.feishu.announceNowPlaying) return;
    if (!spotify.isAuthorized() || chatRuntime?.activePlatform !== "feishu") return;
    if (!chatRuntime.getActiveState()?.state.connected) return;
    announceChecking = true;
    void (async () => {
      try {
        const playback = await spotify.getPlaybackState();
        if (!playback?.is_playing || !playback.item?.uri) return;
        const attribution = ledger.matchTrackRequestWithUser(playback.item);
        if (!attribution?.conversationId?.startsWith("feishu:")) return;
        const key = `${playback.item.uri}:${attribution.requestedAt}`;
        if (key === lastAnnouncedKey) return;
        lastAnnouncedKey = key;

        const chatId = attribution.conversationId.slice("feishu:".length);
        // Use the exact same thumbnail selector as buildNowPlayingAnnouncementCard so cover keys always match.
        const imageUrl = coverImageUrlForItem(playback.item);
        const coverKeys = new Map<string, string>();
        if (imageUrl && chatRuntime?.canUploadFeishuCoverImages()) {
          const uploaded = await chatRuntime.uploadFeishuCoverImage(imageUrl);
          if (uploaded) coverKeys.set(imageUrl, uploaded);
        }
        const card = buildNowPlayingAnnouncementCard(
          playback.item,
          attribution.requestedByName,
          coverKeys,
          {
            requesterOpenId: attribution.requestedByUserId,
            mentionRequester: effectiveSettings.feishu.announceMentionRequester,
            skipVoteThreshold: config.policy.skipVoteThreshold,
          },
        );
        const fallbackText = `🎵 轮到 ${attribution.requestedByName} 点的 ${trackLabel(playback.item)} 开播啦`;
        const sentMessageId = await chatRuntime?.sendFeishuCard(chatId, card, fallbackText);
        trackInteractiveCard(sentMessageId, chatId);
      } catch {
        // Best-effort ambient announcement; never interrupt core jukebox loop.
      } finally {
        announceChecking = false;
      }
    })();
  }, 12_000);
  announceTimer.unref?.();
  liveRadio.start(10_000);

  const automationRunner = new OfficeAutomationRunner({
    store: automationStore,
    spotify,
    jukebox,
    onDailySummary: async (now) => {
      const summary = ledger.getDailySummary(3, now.getTime());
      if (summary.totalRequests === 0 || summary.conversationIds.length === 0) return;
      const dateLabel = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      const markdown = formatDailySummaryMarkdown(summary, dateLabel);
      const card = buildDailySummaryCard(summary, dateLabel);
      for (const conversationId of summary.conversationIds) {
        if (conversationId.startsWith("feishu:")) {
          const chatId = conversationId.slice("feishu:".length);
          await chatRuntime?.sendFeishuCard(chatId, card, markdown).catch(() => undefined);
        } else if (conversationId.startsWith("wecom:")) {
          const chatId = conversationId.slice("wecom:".length);
          await chatRuntime?.sendWeComMarkdown(chatId, markdown).catch(() => undefined);
        }
      }
    },
    logger: {
      info: (event) => appLogger.info(event),
      warn: (event) => appLogger.warn(event),
    },
  });
  automationRunnerRef = automationRunner;
  automationRunner.start(30_000);

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    automationRunner.stop();
    liveRadio.stop();
    if (announceTimer !== undefined) {
      clearInterval(announceTimer);
      announceTimer = undefined;
    }
    appLogger.info({ eventCode: "APP_STOPPING", signal });

    void Promise.allSettled([chatRuntime!.stop(), authServer.stop()]).then((results) => {
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failures.length > 0) {
        appLogger.error({
          eventCode: "APP_STOP_FAILED",
          failureCount: failures.length,
          errorCodes: failures.map((failure) => safeErrorCode(failure.reason)),
        });
        process.exitCode = 1;
      } else {
        appLogger.info({ eventCode: "APP_STOPPED" });
      }
    });
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  if (fatalLogger) {
    fatalLogger.error({ eventCode: "APP_START_FAILED", errorCode: safeErrorCode(error) });
  } else {
    process.stderr.write("Jukebox service failed to start.\n");
  }
  process.exitCode = 1;
});

function dingTalkLogger(logger: JsonlStructuredLogger): DingTalkBotLogger {
  const write = (
    level: "info" | "warn" | "error",
    message: string,
    metadata: DingTalkLogMetadata = {},
  ): void => {
    const eventCode = typeof metadata.eventCode === "string"
      ? metadata.eventCode
      : "DINGTALK_UNSPECIFIED";
    logger[level]({ ...metadata, eventCode, message });
  };
  return {
    info: (message, metadata) => write("info", message, metadata),
    warn: (message, metadata) => write("warn", message, metadata),
    error: (message, metadata) => write("error", message, metadata),
  };
}

function feishuLogger(logger: JsonlStructuredLogger): FeishuBotLogger {
  const write = (
    level: "info" | "warn" | "error",
    message: string,
    metadata: FeishuLogMetadata = {},
  ): void => {
    const eventCode = typeof metadata.eventCode === "string"
      ? metadata.eventCode
      : "FEISHU_UNSPECIFIED";
    logger[level]({ ...metadata, eventCode, message });
  };
  return {
    info: (message, metadata) => write("info", message, metadata),
    warn: (message, metadata) => write("warn", message, metadata),
    error: (message, metadata) => write("error", message, metadata),
  };
}

function wecomLogger(logger: JsonlStructuredLogger): WeComBotLogger {
  const write = (
    level: "info" | "warn" | "error",
    message: string,
    metadata: WeComLogMetadata = {},
  ): void => {
    const eventCode = typeof metadata.eventCode === "string"
      ? metadata.eventCode
      : "WECOM_UNSPECIFIED";
    logger[level]({ ...metadata, eventCode, message });
  };
  return {
    info: (message, metadata) => write("info", message, metadata),
    warn: (message, metadata) => write("warn", message, metadata),
    error: (message, metadata) => write("error", message, metadata),
  };
}

function chatRuntimeLogger(logger: JsonlStructuredLogger): ChatPlatformRuntimeLogger {
  return {
    info: (event) => logger.info(event),
    warn: (event) => logger.warn(event),
    error: (event) => logger.error(event),
  };
}

function spotifyConfiguration(
  config: AppConfig,
  settings: RuntimeSettings,
): AppConfig["spotify"] {
  return {
    clientId: settings.spotify.clientId ?? "",
    clientSecret: settings.spotify.clientSecret ?? "",
    redirectUri: config.spotify.redirectUri,
    deviceName: settings.spotify.deviceName ?? undefined,
    proxyUrl: settings.spotify.proxyUrl ?? undefined,
  };
}

function applyResolvedConfiguration(
  config: AppConfig,
  feishu: { adminUserIds: Set<string> },
  wecom: { adminUserIds: Set<string> },
  settings: RuntimeSettings,
): void {
  config.dingtalk.clientId = settings.dingtalk.clientId ?? "";
  config.dingtalk.clientSecret = settings.dingtalk.clientSecret ?? "";
  config.dingtalk.adminUserIds = new Set(settings.dingtalk.adminUserIds);
  config.dingtalk.maxQueuedMessages = settings.dingtalk.maxQueuedMessages;
  config.dingtalk.busyReplyCooldownMs = settings.dingtalk.busyReplyCooldownMs;
  feishu.adminUserIds = new Set(settings.feishu.adminUserIds);
  wecom.adminUserIds = new Set(settings.wecom.adminUserIds);

  Object.assign(config.spotify, spotifyConfiguration(config, settings));
  config.policy.allowExplicit = settings.policy.allowExplicit;
  config.policy.duplicateWindowMinutes = settings.policy.duplicateWindowMinutes;
  config.policy.searchResultMinutes = settings.policy.searchResultMinutes;
  config.policy.skipCooldownSeconds = settings.policy.skipCooldownSeconds;
  config.policy.skipVoteThreshold = settings.policy.skipVoteThreshold;
  config.feishu = {
    replyInThread: settings.feishu.replyInThread,
    announceNowPlaying: settings.feishu.announceNowPlaying,
    announceMentionRequester: settings.feishu.announceMentionRequester,
    reactOnReceive: settings.feishu.reactOnReceive,
  };
}

function installSafeConsoleBridge(logger: JsonlStructuredLogger): void {
  const bridge = (level: StructuredLogLevel) => (...values: unknown[]): void => {
    logger.thirdParty(level, values, "UNSTRUCTURED_CONSOLE_OUTPUT");
  };
  console.log = bridge("info");
  console.info = bridge("info");
  console.warn = bridge("warn");
  console.error = bridge("error");
}

function safeErrorCode(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return error instanceof Error && error.name ? error.name : "UNKNOWN";
}

async function resolveCoverImageKeys(
  reply: JukeboxReply,
  canUpload: () => boolean,
  uploadCover: (imageUrl: string) => Promise<string | undefined>,
  budgetMs = 1_200,
): Promise<CoverImageKeyMap> {
  if (!canUpload()) return new Map();
  const urls = collectReplyCoverImageUrls(reply);
  if (urls.length === 0) return new Map();

  const resolved = new Map<string, string>();
  const uploadAll = Promise.allSettled(
    urls.map(async (url) => {
      const key = await uploadCover(url);
      if (key) resolved.set(url, key);
    }),
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    uploadAll,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, budgetMs);
      timer.unref?.();
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  return resolved;
}

interface FeishuCardActionHooks {
  sendNewCard?: (
    chatId: string,
    card: import("./feishu-cards.js").FeishuCard2,
    fallbackText: string,
  ) => Promise<string | undefined>;
  trackLiveRadio?: (chatId: string, messageId: string) => void;
  trackInteractiveCard?: (messageId: string, chatId: string) => void;
  notifyLiveRadioChanged?: () => void;
}

function feishuMenuCommandFor(eventKey: string): import("./commands.js").BotCommand | null {
  const raw = eventKey.trim();
  const normalized = raw.toLowerCase();
  if (normalized.startsWith("mood:")) {
    const mood = raw.slice(5).trim();
    return mood ? { kind: "playlist", query: mood } : null;
  }
  switch (normalized) {
    case "show_current":
    case "current":
      return { kind: "current" };
    case "show_queue":
    case "queue":
      return { kind: "queue" };
    case "show_mine":
    case "mine":
      return { kind: "mine" };
    case "show_leaderboard":
    case "leaderboard":
      return { kind: "leaderboard" };
    case "random_pick":
    case "random":
      return { kind: "random" };
    case "skip_track":
    case "skip":
      return { kind: "skip" };
    case "show_lyrics":
    case "lyrics":
      return { kind: "lyrics" };
    case "show_radio":
    case "radio":
      return { kind: "radio" };
    case "show_devices":
    case "devices":
      return { kind: "devices" };
    case "show_status":
    case "status":
      return { kind: "status" };
    case "show_automation":
    case "automation":
      return { kind: "automation" };
    case "show_help":
    case "help":
      return { kind: "help" };
    case "mood_chinese":
      return { kind: "playlist", query: "华语经典" };
    case "mood_chill":
      return { kind: "playlist", query: "轻音乐" };
    case "mood_instrumental":
      return { kind: "playlist", query: "纯音乐" };
    case "mood_lofi":
      return { kind: "playlist", query: "lofi" };
    case "mood_lunch":
      return { kind: "playlist", query: "午休歌单" };
    case "mood_focus":
      return { kind: "playlist", query: "专注歌单" };
    case "mood_work":
      return { kind: "playlist", query: "工作歌单" };
    case "mood_energy":
      return { kind: "playlist", query: "提神歌单" };
    case "mood_offwork":
      return { kind: "playlist", query: "下班歌单" };
    case "mood_jazz":
      return { kind: "playlist", query: "爵士歌单" };
    case "mood_cafe":
      return { kind: "playlist", query: "咖啡馆" };
    default:
      return null;
  }
}

function classifyFeishuReactionEmoji(emojiType: string): "skip" | "like" | null {
  const normalized = emojiType.trim().toUpperCase();
  if (
    normalized === "NEXT"
    || normalized === "FASTFORWARD"
    || normalized === "SKIP"
    || normalized === "THUMBSDOWN"
    || normalized === "CRY"
    || normalized === "SOB"
    || normalized === "NO"
  ) {
    return "skip";
  }
  if (
    normalized === "THUMBSUP"
    || normalized === "HEART"
    || normalized === "FIRE"
    || normalized === "APPLAUSE"
    || normalized === "CLAP"
    || normalized === "MUSCLE"
    || normalized === "OK"
    || normalized === "YEAH"
  ) {
    return "like";
  }
  return null;
}

async function handleFeishuCardAction(
  jukebox: JukeboxService,
  cardContext: FeishuCardActionContext,
  adminUserIds: ReadonlySet<string>,
  canUploadCover: () => boolean,
  uploadCover: (imageUrl: string) => Promise<string | undefined>,
  hooks: FeishuCardActionHooks = {},
): Promise<FeishuCardCallbackResponse> {
  const action = parseFeishuCardAction(cardContext.actionValue, {
    formValue: cardContext.formValue,
    inputValue: cardContext.inputValue,
    actionOption: cardContext.actionOption,
  });
  if (!action) {
    return {
      toast: {
        type: "warning",
        content: "不支持或已失效的卡片操作。",
      },
    };
  }

  const deliver = async (
    response: FeishuCardCallbackResponse,
    options?: { trackAsRadio?: boolean; trackAsInteractive?: boolean; fallbackText?: string },
  ): Promise<FeishuCardCallbackResponse> => {
    if (action.spawn && response.card?.data && hooks.sendNewCard) {
      const sentId = await hooks.sendNewCard(
        cardContext.chatId,
        response.card.data,
        options?.fallbackText ?? response.toast?.content ?? "点歌结果",
      );
      if (sentId) {
        if (options?.trackAsRadio) hooks.trackLiveRadio?.(cardContext.chatId, sentId);
        if (options?.trackAsInteractive) hooks.trackInteractiveCard?.(sentId, cardContext.chatId);
      }
      return {
        toast: response.toast ?? { type: "info", content: "已在聊天中发送结果卡片" },
      };
    }
    if (options?.trackAsRadio) {
      hooks.trackLiveRadio?.(cardContext.chatId, cardContext.messageId);
    } else if (options?.trackAsInteractive) {
      hooks.trackInteractiveCard?.(cardContext.messageId, cardContext.chatId);
    }
    return response;
  };

  const commandContext = {
    platform: "feishu" as const,
    userId: cardContext.userId,
    userName: cardContext.userName,
    conversationId: cardContext.conversationId,
  };

  try {
    switch (action.action) {
      case "select_track": {
        try {
          const reply = await jukebox.selectSearchCandidateBySession(
            action.sessionId,
            action.index,
            commandContext,
          );
          if (reply.kind === "queued") {
            hooks.notifyLiveRadioChanged?.();
            const coverKeys = await resolveCoverImageKeys(reply, canUploadCover, uploadCover);
            return await deliver({
              toast: {
                type: reply.alreadyQueued ? "info" : "success",
                content: reply.alreadyQueued
                  ? `歌曲已在队列中：${reply.track.name}`
                  : `已加入队列：${reply.track.name}`,
              },
              card: {
                type: "raw",
                data: buildQueuedCard(reply, cardContext.userName, coverKeys),
              },
            }, { fallbackText: reply.text });
          }
          return {
            toast: { type: "info", content: reply.text },
          };
        } catch (error) {
          if (error instanceof UserVisibleError && error.code === "SEARCH_SESSION_ALREADY_PICKED") {
            return {
              toast: { type: "info", content: error.message },
            };
          }
          if (
            error instanceof UserVisibleError
            && (error.code === "SEARCH_SESSION_NOT_FOUND" || error.code === "SEARCH_SESSION_EXPIRED")
          ) {
            return {
              toast: { type: "warning", content: error.message },
              card: {
                type: "raw",
                data: buildNoticeCard("搜索卡片已失效", error.message, "orange"),
              },
            };
          }
          return {
            toast: { type: "error", content: userMessage(error) },
          };
        }
      }
      case "page_search": {
        try {
          const reply = jukebox.getSearchPageBySession(action.sessionId, action.page);
          const coverKeys = await resolveCoverImageKeys(reply, canUploadCover, uploadCover);
          return {
            toast: {
              type: "info",
              content: (reply.page ?? 0) === 0 ? "已切回第 1–5 条结果" : "已切换到更多搜索结果",
            },
            card: {
              type: "raw",
              data: buildSearchResultsCard(reply, coverKeys),
            },
          };
        } catch (error) {
          if (
            error instanceof UserVisibleError
            && (error.code === "SEARCH_SESSION_NOT_FOUND" || error.code === "SEARCH_SESSION_EXPIRED")
          ) {
            return {
              toast: { type: "warning", content: error.message },
              card: {
                type: "raw",
                data: buildNoticeCard("搜索卡片已失效", error.message, "orange"),
              },
            };
          }
          return {
            toast: { type: "error", content: userMessage(error) },
          };
        }
      }
      case "cancel_search": {
        try {
          const reply = jukebox.cancelSearchBySession(action.sessionId, {
            userId: cardContext.userId,
            isAdmin: adminUserIds.has(cardContext.userId),
          });
          return {
            toast: { type: "info", content: reply.text },
            card: {
              type: "raw",
              data: buildCancelledCard(reply.text),
            },
          };
        } catch (error) {
          if (error instanceof UserVisibleError && error.code === "CANCEL_FORBIDDEN") {
            return {
              toast: { type: "warning", content: error.message },
            };
          }
          throw error;
        }
      }
      case "form_search": {
        if (!action.query) {
          return {
            toast: { type: "warning", content: "请输入歌名、歌手或歌曲链接" },
          };
        }
        try {
          const reply = await jukebox.executeRich(parseCommand(action.query), commandContext, {
            preferSearchCard: true,
            treatUnknownAsSearch: true,
          });
          if (reply.kind === "queued" || reply.kind === "batch_queued") {
            hooks.notifyLiveRadioChanged?.();
          }
          const coverKeys = await resolveCoverImageKeys(reply, canUploadCover, uploadCover);
          const outbound = toFeishuOutboundReply(reply, coverKeys);
          if (outbound.kind === "card") {
            return await deliver({
              toast: {
                type: reply.kind === "queued" ? "success" : "info",
                content: reply.kind === "queued"
                  ? `已加入队列：${reply.track.name}`
                  : `已搜索：${action.query}`,
              },
              card: { type: "raw", data: outbound.card },
            }, {
              trackAsRadio: reply.kind === "radio",
              trackAsInteractive: reply.kind === "current" || reply.kind === "skip_vote",
              fallbackText: outbound.fallbackText,
            });
          }
          return {
            toast: { type: "info", content: outbound.text },
          };
        } catch (error) {
          if (error instanceof UserVisibleError && error.code === "TRACK_NOT_FOUND") {
            return await deliver({
              toast: { type: "warning", content: error.message },
              card: { type: "raw", data: buildNotFoundCard(action.query, error.message) },
            }, { fallbackText: error.message });
          }
          return {
            toast: { type: "error", content: userMessage(error) },
          };
        }
      }
      case "switch_source": {
        const providerPrefixMap: Record<typeof action.provider, { prefix: string; label: string }> = {
          spotify: { prefix: "", label: "Spotify" },
          netease: { prefix: "网易云 ", label: "网易云音乐" },
          qq: { prefix: "QQ音乐 ", label: "QQ 音乐" },
          apple: { prefix: "Apple Music ", label: "Apple Music" },
          kugou: { prefix: "酷狗 ", label: "酷狗音乐" },
          kuwo: { prefix: "酷我 ", label: "酷我音乐" },
          bilibili: { prefix: "B站 ", label: "B站音乐" },
          youtube: { prefix: "YouTube Music ", label: "YouTube Music" },
        };
        const target = providerPrefixMap[action.provider];
        const scopedQuery = `${target.prefix}${action.query}`;
        try {
          const reply = await jukebox.executeRich(
            { kind: "search", query: scopedQuery },
            commandContext,
          );
          if (reply.kind === "search_results") {
            const coverKeys = await resolveCoverImageKeys(reply, canUploadCover, uploadCover);
            return {
              toast: {
                type: "info",
                content: `已切换至 ${target.label} 搜索`,
              },
              card: { type: "raw", data: buildSearchResultsCard(reply, coverKeys) },
            };
          }
          return { toast: { type: "info", content: reply.text } };
        } catch (error) {
          if (error instanceof UserVisibleError && error.code === "TRACK_NOT_FOUND") {
            return {
              toast: { type: "warning", content: error.message },
              card: { type: "raw", data: buildNotFoundCard(scopedQuery, error.message) },
            };
          }
          return {
            toast: { type: "error", content: userMessage(error) },
          };
        }
      }
      case "queue_uri": {
        const reply = await jukebox.queueTrackUri(action.uri, commandContext);
        hooks.notifyLiveRadioChanged?.();
        const coverKeys = await resolveCoverImageKeys(reply, canUploadCover, uploadCover);
        return await deliver({
          toast: {
            type: reply.alreadyQueued ? "info" : "success",
            content: reply.alreadyQueued
              ? `歌曲已在队列中：${reply.track.name}`
              : `已加入队列：${reply.track.name}`,
          },
          card: {
            type: "raw",
            data: buildQueuedCard(reply, cardContext.userName, coverKeys),
          },
        }, { fallbackText: reply.text });
      }
      case "random_pick": {
        const reply = await jukebox.executeRich({ kind: "random" }, commandContext);
        if (reply.kind === "queued") {
          hooks.notifyLiveRadioChanged?.();
          const coverKeys = await resolveCoverImageKeys(reply, canUploadCover, uploadCover);
          return await deliver({
            toast: { type: "success", content: `🎲 随机点播：${reply.track.name}` },
            card: {
              type: "raw",
              data: buildQueuedCard(reply, cardContext.userName, coverKeys),
            },
          }, { fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "queue_mood": {
        const reply = await jukebox.executeRich(
          { kind: "playlist", query: action.mood },
          commandContext,
        );
        if (reply.kind === "batch_queued") {
          hooks.notifyLiveRadioChanged?.();
          const coverKeys = await resolveCoverImageKeys(reply, canUploadCover, uploadCover);
          return await deliver({
            toast: {
              type: "success",
              content: `✅ 已从${reply.sourceTitle}加入 ${reply.tracks.length} 首`,
            },
            card: {
              type: "raw",
              data: buildBatchQueuedCard(reply, coverKeys),
            },
          }, { fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "toggle_playback": {
        const toggleReply = await jukebox.executeRich(
          { kind: action.target === "pause" ? "pause" : "resume" },
          commandContext,
        );
        hooks.notifyLiveRadioChanged?.();
        try {
          const currentReply = await jukebox.executeRich({ kind: "current" }, commandContext);
          if (currentReply.kind === "current") {
            const coverKeys = await resolveCoverImageKeys(currentReply, canUploadCover, uploadCover);
            return {
              toast: { type: "success", content: toggleReply.text },
              card: { type: "raw", data: buildCurrentCard(currentReply, coverKeys, toggleReply.text) },
            };
          }
        } catch {
          // Toggle already succeeded.
        }
        return {
          toast: { type: "success", content: toggleReply.text },
        };
      }
      case "adjust_volume": {
        const volResult = await jukebox.adjustVolume(action.delta, commandContext);
        hooks.notifyLiveRadioChanged?.();
        try {
          const currentReply = await jukebox.executeRich({ kind: "current" }, commandContext);
          if (currentReply.kind === "current") {
            const coverKeys = await resolveCoverImageKeys(currentReply, canUploadCover, uploadCover);
            return {
              toast: { type: "success", content: volResult.text },
              card: { type: "raw", data: buildCurrentCard(currentReply, coverKeys, volResult.text) },
            };
          }
        } catch {
          // Volume change already succeeded.
        }
        return {
          toast: { type: "success", content: volResult.text },
        };
      }
      case "set_volume": {
        const volReply = await jukebox.executeRich(
          { kind: "volume", percent: action.percent },
          commandContext,
        );
        hooks.notifyLiveRadioChanged?.();
        try {
          const currentReply = await jukebox.executeRich({ kind: "current" }, commandContext);
          if (currentReply.kind === "current") {
            const coverKeys = await resolveCoverImageKeys(currentReply, canUploadCover, uploadCover);
            return {
              toast: { type: "success", content: volReply.text },
              card: { type: "raw", data: buildCurrentCard(currentReply, coverKeys, volReply.text) },
            };
          }
        } catch {
          // Volume set already succeeded.
        }
        return {
          toast: { type: "success", content: volReply.text },
        };
      }
      case "select_device": {
        const switched = await jukebox.selectDeviceById(action.deviceId, commandContext);
        hooks.notifyLiveRadioChanged?.();
        try {
          const devicesReply = await jukebox.executeRich({ kind: "devices" }, commandContext);
          if (devicesReply.kind === "devices") {
            return {
              toast: { type: "success", content: switched.text },
              card: { type: "raw", data: buildDevicesCard(devicesReply, switched.text) },
            };
          }
        } catch {
          // Device switch already succeeded.
        }
        return { toast: { type: "success", content: switched.text } };
      }
      case "toggle_automation": {
        const updated = await jukebox.toggleAutomationFlag(action.flag, commandContext);
        return {
          toast: { type: "success", content: updated.notice },
          card: { type: "raw", data: buildAutomationCard(updated.reply, updated.notice) },
        };
      }
      case "show_queue":
      case "refresh_queue": {
        const reply = await jukebox.executeRich({ kind: "queue" }, commandContext);
        if (reply.kind === "queue") {
          return await deliver({
            toast: { type: "info", content: "队列已刷新" },
            card: { type: "raw", data: buildQueueCard(reply) },
          }, { fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "show_current":
      case "refresh_current": {
        const reply = await jukebox.executeRich({ kind: "current" }, commandContext);
        if (reply.kind === "current") {
          const coverKeys = await resolveCoverImageKeys(reply, canUploadCover, uploadCover);
          return await deliver({
            toast: { type: "info", content: "已刷新当前播放" },
            card: { type: "raw", data: buildCurrentCard(reply, coverKeys) },
          }, { trackAsInteractive: true, fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "show_lyrics":
      case "refresh_lyrics": {
        const reply = await jukebox.executeRich({ kind: "lyrics" }, commandContext);
        if (reply.kind === "lyrics") {
          return await deliver({
            toast: { type: "info", content: reply.found ? "已加载歌词" : "暂无公开歌词" },
            card: { type: "raw", data: buildLyricsCard(reply) },
          }, { fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "show_radio":
      case "refresh_radio": {
        const reply = await jukebox.executeRich({ kind: "radio" }, commandContext);
        if (reply.kind === "radio") {
          const coverKeys = await resolveCoverImageKeys(reply, canUploadCover, uploadCover);
          return await deliver({
            toast: { type: "info", content: "实时电台大屏已刷新" },
            card: { type: "raw", data: buildLiveRadioCard(reply, coverKeys) },
          }, { trackAsRadio: true, fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "show_devices": {
        const reply = await jukebox.executeRich({ kind: "devices" }, commandContext);
        if (reply.kind === "devices") {
          return await deliver({
            toast: { type: "info", content: "设备列表已刷新" },
            card: { type: "raw", data: buildDevicesCard(reply) },
          }, { fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "show_status": {
        const reply = await jukebox.executeRich({ kind: "status" }, commandContext);
        if (reply.kind === "status") {
          return await deliver({
            toast: { type: "info", content: "运行状态已刷新" },
            card: { type: "raw", data: buildStatusCard(reply) },
          }, { fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "show_automation": {
        const reply = await jukebox.executeRich({ kind: "automation" }, commandContext);
        if (reply.kind === "automation") {
          return await deliver({
            toast: { type: "info", content: "已打开办公自动化面板" },
            card: { type: "raw", data: buildAutomationCard(reply) },
          }, { fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "show_mine": {
        const reply = await jukebox.executeRich({ kind: "mine" }, commandContext);
        if (reply.kind === "mine") {
          return await deliver({
            toast: { type: "info", content: "已加载我的点歌" },
            card: { type: "raw", data: buildMineCard(reply) },
          }, { fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "show_help": {
        const reply = await jukebox.executeRich({ kind: "help" }, commandContext);
        if (reply.kind === "help") {
          return {
            toast: { type: "info", content: "已返回点歌主菜单" },
            card: { type: "raw", data: buildHelpCard(reply) },
          };
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "show_leaderboard": {
        const reply = await jukebox.executeRich(
          { kind: "leaderboard", period: action.period },
          commandContext,
        );
        if (reply.kind === "leaderboard") {
          const periodLabel = reply.period === "today"
            ? "今日榜"
            : reply.period === "7d"
              ? "近 7 天榜"
              : reply.period === "30d"
                ? "近 30 天榜"
                : "总榜";
          return await deliver({
            toast: { type: "info", content: `点歌榜已切换至${periodLabel}` },
            card: { type: "raw", data: buildLeaderboardCard(reply) },
          }, { fallbackText: reply.text });
        }
        return { toast: { type: "info", content: reply.text } };
      }
      case "skip_track": {
        const skipReply = await jukebox.executeRich({ kind: "skip" }, commandContext);
        hooks.notifyLiveRadioChanged?.();
        if (skipReply.kind === "skip_vote") {
          return await deliver({
            toast: { type: "info", content: skipReply.text },
            card: { type: "raw", data: buildSkipVoteCard(skipReply) },
          }, { trackAsInteractive: true, fallbackText: skipReply.text });
        }
        try {
          const queueReply = await jukebox.executeRich({ kind: "queue" }, commandContext);
          if (queueReply.kind === "queue") {
            return await deliver({
              toast: { type: "success", content: skipReply.text },
              card: { type: "raw", data: buildQueueCard(queueReply, skipReply.text) },
            }, { fallbackText: skipReply.text });
          }
        } catch {
          // Skip already succeeded; avoid failing the whole action if queue refresh fails.
        }
        return await deliver({
          toast: { type: "success", content: skipReply.text },
          card: {
            type: "raw",
            data: buildNoticeCard("⏭️ 已切到下一首", `${skipReply.text}\n队列刷新暂不可用。`, "green"),
          },
        }, { fallbackText: skipReply.text });
      }
    }
  } catch (error) {
    return {
      toast: { type: "error", content: userMessage(error) },
    };
  }
}

async function handleWeComCardAction(
  jukebox: JukeboxService,
  cardContext: WeComCardActionContext,
  adminUserIds: ReadonlySet<string>,
) {
  const action = parseWeComCardActionKey(cardContext.eventKey);
  if (!action) return null;

  const commandContext = {
    platform: "wecom" as const,
    userId: cardContext.userId,
    userName: cardContext.userName,
    conversationId: cardContext.conversationId,
  };

  try {
    switch (action.action) {
      case "select_track": {
        const reply = await jukebox.selectSearchCandidateBySession(
          action.sessionId,
          action.index,
          commandContext,
        );
        return reply.kind === "queued"
          ? buildWeComQueuedCard(reply, cardContext.taskId)
          : buildWeComNoticeCard("点歌结果", reply.text, cardContext.taskId);
      }
      case "page_search": {
        const reply = jukebox.getSearchPageBySession(action.sessionId, action.page);
        return buildWeComSearchCard(reply, cardContext.taskId);
      }
      case "cancel_search": {
        const reply = jukebox.cancelSearchBySession(action.sessionId, {
          userId: cardContext.userId,
          isAdmin: adminUserIds.has(cardContext.userId),
        });
        return buildWeComNoticeCard("已取消选歌", reply.text, cardContext.taskId);
      }
      case "show_queue": {
        const reply = await jukebox.executeRich({ kind: "queue" }, commandContext);
        return reply.kind === "queue"
          ? buildWeComQueueCard(reply, cardContext.taskId)
          : buildWeComNoticeCard("播放队列", reply.text, cardContext.taskId);
      }
      case "show_current": {
        const reply = await jukebox.executeRich({ kind: "current" }, commandContext);
        return reply.kind === "current"
          ? buildWeComCurrentCard(reply, cardContext.taskId)
          : buildWeComNoticeCard("当前播放", reply.text, cardContext.taskId);
      }
      case "show_leaderboard": {
        const reply = await jukebox.executeRich({ kind: "leaderboard" }, commandContext);
        return buildWeComNoticeCard("🏆 办公室点歌榜", toWeComOutboundReply(reply), cardContext.taskId);
      }
      case "random_pick": {
        const reply = await jukebox.executeRich({ kind: "random" }, commandContext);
        return reply.kind === "queued"
          ? buildWeComQueuedCard(reply, cardContext.taskId)
          : buildWeComNoticeCard("随机点歌", reply.text, cardContext.taskId);
      }
      case "queue_mood": {
        const reply = await jukebox.executeRich({ kind: "playlist", query: action.mood }, commandContext);
        return reply.kind === "batch_queued"
          ? buildWeComBatchQueuedCard(reply, cardContext.taskId)
          : buildWeComNoticeCard("氛围歌单", reply.text, cardContext.taskId);
      }
      case "skip_track": {
        return buildWeComSkipConfirmCard(cardContext.taskId);
      }
      case "confirm_skip": {
        const skipReply = await jukebox.executeRich({ kind: "skip" }, commandContext);
        const queueReply = await jukebox.executeRich({ kind: "queue" }, commandContext).catch(() => null);
        return queueReply?.kind === "queue"
          ? buildWeComQueueCard(queueReply, cardContext.taskId, skipReply.text)
          : buildWeComNoticeCard("切歌结果", skipReply.text, cardContext.taskId);
      }
    }
  } catch (error) {
    return buildWeComNoticeCard("操作提示", userMessage(error), cardContext.taskId);
  }
}
