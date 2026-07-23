import { parseCommand } from "./commands.js";
import { loadConfig } from "./config.js";
import { userMessage } from "./errors.js";
import { JukeboxService } from "./jukebox-service.js";
import { MusicCatalogRouter } from "./music-catalog-router.js";
import { RequestLedger } from "./request-ledger.js";
import { SpotifyClient } from "./spotify-client.js";
import { SpotifyTokenStore } from "./token-store.js";

async function main(): Promise<void> {
  const rawCommand = process.argv.slice(2).join(" ").trim();
  if (!rawCommand) {
    console.error('用法：npm run simulate -- "点歌 Viva La Vida Coldplay"');
    process.exitCode = 2;
    return;
  }

  const config = loadConfig({ requireDingTalk: false });
  const spotify = new SpotifyClient(config.spotify, new SpotifyTokenStore(config.dataDir));
  const ledger = new RequestLedger(config.dataDir, config.policy);
  await Promise.all([spotify.initialize(), ledger.initialize()]);

  const jukebox = new JukeboxService(spotify, ledger, config, {
    catalog: new MusicCatalogRouter(spotify),
  });
  const response = await jukebox.execute(parseCommand(rawCommand), {
    userId: "local-simulator",
    userName: "本地测试",
    isLocalAdmin: true,
  });
  console.log(response);
}

main().catch((error: unknown) => {
  console.error(userMessage(error));
  process.exitCode = 1;
});
