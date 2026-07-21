import { AuthServer } from "./auth-server.js";
import { parseCommand } from "./commands.js";
import { loadConfig } from "./config.js";
import { DingTalkBot } from "./dingtalk-bot.js";
import { userMessage } from "./errors.js";
import { JukeboxService } from "./jukebox-service.js";
import { RequestLedger } from "./request-ledger.js";
import { SpotifyClient } from "./spotify-client.js";
import { SpotifyTokenStore } from "./token-store.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const spotify = new SpotifyClient(config.spotify, new SpotifyTokenStore(config.dataDir));
  const ledger = new RequestLedger(config.dataDir, config.policy);
  await Promise.all([spotify.initialize(), ledger.initialize()]);

  const jukebox = new JukeboxService(spotify, ledger, config);
  const bot = new DingTalkBot({
    clientId: config.dingtalk.clientId,
    clientSecret: config.dingtalk.clientSecret,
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
  });

  await authServer.start();
  const controlAddress = authServer.getAddress();
  console.log(`本地控制页：${controlAddress?.url ?? `http://${config.server.host}:${config.server.port}`}/`);
  console.log(spotify.isAuthorized() ? "Spotify 已连接。" : "Spotify 尚未连接，请先打开控制页完成授权。");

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
    console.log(`收到 ${signal}，正在安全停止服务…`);

    void Promise.allSettled([bot.stop(), authServer.stop()]).then((results) => {
      const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failures.length > 0) {
        failures.forEach((failure) => console.error("停止服务失败", failure.reason));
        process.exitCode = 1;
      }
    });
  };

  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error("服务启动失败", error);
  process.exitCode = 1;
});
