import { AuthServer } from "./auth-server.js";
import { parseCommand } from "./commands.js";
import { loadConfig } from "./config.js";
import { DingTalkBot, type DingTalkBotLogger, type DingTalkLogMetadata } from "./dingtalk-bot.js";
import { userMessage } from "./errors.js";
import { JukeboxService } from "./jukebox-service.js";
import { RequestLedger } from "./request-ledger.js";
import { SpotifyClient } from "./spotify-client.js";
import { JsonlStructuredLogger, type StructuredLogLevel } from "./structured-logger.js";
import { SpotifyTokenStore } from "./token-store.js";

let fatalLogger: JsonlStructuredLogger | undefined;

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
  fatalLogger = appLogger;
  installSafeConsoleBridge(appLogger);

  const spotify = new SpotifyClient(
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

  let bot: DingTalkBot | undefined;
  const jukebox = new JukeboxService(spotify, ledger, config, {
    getDingTalkState: () => bot?.connectionState,
  });
  bot = new DingTalkBot({
    clientId: config.dingtalk.clientId,
    clientSecret: config.dingtalk.clientSecret,
    maxQueuedMessages: config.dingtalk.maxQueuedMessages,
    busyReplyCooldownMs: config.dingtalk.busyReplyCooldownMs,
    logger: dingTalkLogger(dingTalkStructuredLogger),
    handler: async (rawText, context) => {
      try {
        return await jukebox.execute(parseCommand(rawText), context);
      } catch (error) {
        return userMessage(error);
      }
    },
  });
  const authServer = new AuthServer(config, spotify, {
    requestLedger: ledger,
    getDingTalkState: () => bot.connectionState,
    runtime: {
      releaseId: runtime.releaseId,
      startedAt,
      pid: process.pid,
    },
  });

  await authServer.start();
  const controlAddress = authServer.getAddress();
  appLogger.info({
    eventCode: "APP_STARTED",
    host: controlAddress?.host ?? config.server.host,
    port: controlAddress?.port ?? config.server.port,
    spotifyAuthorized: spotify.isAuthorized(),
  });

  try {
    await bot.start();
  } catch (error) {
    await authServer.stop();
    throw error;
  }

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    appLogger.info({ eventCode: "APP_STOPPING", signal });

    void Promise.allSettled([bot.stop(), authServer.stop()]).then((results) => {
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
