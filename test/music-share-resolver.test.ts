import assert from "node:assert/strict";
import test from "node:test";

import { parseCommand } from "../src/commands.js";
import { YoutubeMusicCatalog } from "../src/external-music-catalog.js";
import { MusicCatalogRouter } from "../src/music-catalog-router.js";
import {
  containsMusicShareUrl,
  extractEmbeddedMusicUrl,
  extractShareTextFallbackQuery,
  isAllowedMusicShortUrl,
  resolveShortMusicUrl,
} from "../src/music-share-resolver.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

test("extracts embedded URLs, validates short-link allowlist, and parses mobile share copy", () => {
  const shareCopy = "分享周杰伦的单曲《晴天》: https://163cn.tv/abc123 (@网易云音乐)";
  assert.equal(extractEmbeddedMusicUrl(shareCopy), "https://163cn.tv/abc123");
  assert.equal(isAllowedMusicShortUrl("https://163cn.tv/abc123"), true);
  assert.equal(isAllowedMusicShortUrl("https://b23.tv/xyz999"), true);
  assert.equal(isAllowedMusicShortUrl("https://127.0.0.1/evil"), false);
  assert.equal(isAllowedMusicShortUrl("https://example.com/random"), false);
  assert.equal(containsMusicShareUrl(shareCopy), true);
  assert.deepEqual(parseCommand(shareCopy), { kind: "request", query: shareCopy });
  assert.equal(extractShareTextFallbackQuery(shareCopy), "晴天 周杰伦");
  assert.equal(
    extractShareTextFallbackQuery("【周杰伦 - 夜曲】 https://b23.tv/xyz"),
    "周杰伦 - 夜曲",
  );
});

test("resolves whitelisted short links safely and blocks private/non-HTTPS redirect targets", async () => {
  const expanded = await resolveShortMusicUrl("https://163cn.tv/abc123", {
    httpClient: async () => ({
      status: 302,
      location: "https://music.163.com/song?id=186016",
    }),
  });
  assert.equal(expanded, "https://music.163.com/song?id=186016");

  const blocked = await resolveShortMusicUrl("https://163cn.tv/ssrf", {
    httpClient: async () => ({
      status: 302,
      location: "http://127.0.0.1:3000/api/admin/settings",
    }),
  });
  assert.equal(blocked, null);
});

test("forwards proxy config to overseas catalogs and falls back to share copy on expired short links", async () => {
  let capturedProxyHost: string | undefined;
  const yt = new YoutubeMusicCatalog({
    proxyUrl: "http://127.0.0.1:7897",
    httpClient: async (req) => {
      capturedProxyHost = req.proxy ? `${req.proxy.host}:${req.proxy.port}` : undefined;
      return {
        status: 200,
        data: { title: "Yellow", author_name: "Coldplay - Topic" },
      };
    },
  });
  const ytTrack = await yt.getTrack("yKNxeF4KMsY");
  assert.equal(capturedProxyHost, "127.0.0.1:7897");
  assert.equal(ytTrack?.name, "Yellow");

  const sampleTrack: SpotifyTrack = {
    id: "sp_qt",
    uri: "spotify:track:sp_qt",
    name: "晴天",
    duration_ms: 269_000,
    explicit: false,
    artists: [{ id: "a1", name: "Jay Chou" }],
    album: { name: "葉惠美" },
  };
  let searchedQuery = "";
  const router = new MusicCatalogRouter(
    {
      searchTracks: async (q) => {
        searchedQuery = q;
        return [sampleTrack];
      },
      resolveTrack: async () => sampleTrack,
    },
    {
      shortLinkHttpClient: async () => ({ status: 404 }),
    },
  );

  const fallback = await router.resolveTrack(
    "分享周杰伦的单曲《晴天》: https://163cn.tv/expired (@网易云音乐)",
    false,
  );
  assert.equal(fallback.id, "sp_qt");
  assert.equal(searchedQuery, "晴天 周杰伦");
});
