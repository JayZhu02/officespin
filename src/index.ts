import {
  AdminSettingsService,
  chatConfiguration,
} from "./admin-settings-service.js";
import { AuthServer } from "./auth-server.js";
import { ChatPlatformRuntime, type ChatPlatformRuntimeLogger } from "./chat-platform-runtime.js";
import { parseCommand } from "./commands.js";
import { loadConfig, type AppConfig } from "./config.js";
import { type DingTalkBotLogger, type DingTalkLogMetadata } from "./dingtalk-bot.js";
import { userMessage } from "./errors.js";
import { type FeishuBotLogger, type FeishuLogMetadata } from "./feishu-bot.js";
import { JukeboxService } from "./jukebox-service.js";
import { MusicCatalogRouter } from "./music-catalog-router.js";
import { RequestLedger } from "./request-ledger.js";
import {
  runtimeSettingsEnvironmentFromProcessEnv,
  type RuntimeSettings,
} from "./runtime-settings.js";
import { SettingsStore } from "./settings-store.js";
import { SpotifyRuntime } from "./spotify-runtime.js";
import { JsonlStructuredLogger, type StructuredLogLevel } from "./structured-logger.js";
import { SpotifyTokenStore } from "./token-store.js";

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
  fatalLogger = appLogger;
  installSafeConsoleBridge(appLogger);

  const settingsEnvironment = runtimeSettingsEnvironmentFromProcessEnv();
  const settingsStore = new SettingsStore(config.dataDir, {
    environment: settingsEnvironment,
  });
  await settingsStore.initialize();
  let effectiveSettings = await settingsStore.resolveForRuntime();
  const feishuAdministration = { adminUserIds: new Set<string>() };
  applyResolvedConfiguration(config, feishuAdministration, effectiveSettings);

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
  await Promise.all([spotify.initialize(), ledger.initialize()]);

  let chatRuntime: ChatPlatformRuntime | undefined;
  const catalog = new MusicCatalogRouter(spotify);
  const jukebox = new JukeboxService(spotify, ledger, {
    policy: config.policy,
    dingtalk: config.dingtalk,
    feishu: feishuAdministration,
  }, {
    catalog,
    getChatState: () => chatRuntime?.getActiveState(),
  });

  chatRuntime = new ChatPlatformRuntime({
    dingtalkLogger: dingTalkLogger(dingTalkStructuredLogger),
    feishuLogger: feishuLogger(feishuStructuredLogger),
    logger: chatRuntimeLogger(appLogger),
    handler: async (rawText, context) => {
      try {
        return await jukebox.execute(parseCommand(rawText), context);
      } catch (error) {
        return userMessage(error);
      }
    },
  });
  const adminSettings = new AdminSettingsService({
    settingsStore,
    chatRuntime,
    environment: settingsEnvironment,
    isSpotifyAuthorized: () => spotify.isAuthorized(),
    applyRuntimeSettings: async (settings) => {
      const nextSpotifyConfiguration = spotifyConfiguration(config, settings);
      applyResolvedConfiguration(config, feishuAdministration, settings);
      effectiveSettings = settings;
      jukebox.refreshConfiguration();
      await spotify.reconfigure(nextSpotifyConfiguration);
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

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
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
  settings: RuntimeSettings,
): void {
  config.dingtalk.clientId = settings.dingtalk.clientId ?? "";
  config.dingtalk.clientSecret = settings.dingtalk.clientSecret ?? "";
  config.dingtalk.adminUserIds = new Set(settings.dingtalk.adminUserIds);
  config.dingtalk.maxQueuedMessages = settings.dingtalk.maxQueuedMessages;
  config.dingtalk.busyReplyCooldownMs = settings.dingtalk.busyReplyCooldownMs;
  feishu.adminUserIds = new Set(settings.feishu.adminUserIds);

  Object.assign(config.spotify, spotifyConfiguration(config, settings));
  config.policy.allowExplicit = settings.policy.allowExplicit;
  config.policy.duplicateWindowMinutes = settings.policy.duplicateWindowMinutes;
  config.policy.searchResultMinutes = settings.policy.searchResultMinutes;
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
