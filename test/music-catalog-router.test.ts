import assert from "node:assert/strict";
import test from "node:test";

import { UserVisibleError } from "../src/errors.js";
import type {
  ExternalCatalogTrack,
  ExternalMusicCatalog,
} from "../src/external-music-catalog.js";
import {
  MusicCatalogRouter,
  parseCatalogScopedQuery,
  type SpotifyCatalogPort,
} from "../src/music-catalog-router.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

const SOURCE: ExternalCatalogTrack = {
  provider: "netease",
  id: "185709",
  name: "晴天",
  durationMs: 269_000,
  artists: ["周杰伦"],
  album: "叶惠美",
  externalUrl: "https://music.163.com/song?id=185709",
};

const SPOTIFY_TRACK: SpotifyTrack = {
  id: "spotify-track",
  uri: "spotify:track:spotify-track",
  name: "晴天",
  duration_ms: 269_500,
  explicit: false,
  artists: [{ id: "artist", name: "周杰伦" }],
  album: { name: "叶惠美" },
};

test("parses explicit 网易云 and QQ catalog scopes without swallowing ordinary queries", () => {
  assert.deepEqual(parseCatalogScopedQuery("网易云：晴天 周杰伦"), {
    provider: "netease",
    query: "晴天 周杰伦",
  });
  assert.deepEqual(parseCatalogScopedQuery("QQ音乐 稻香"), {
    provider: "qq",
    query: "稻香",
  });
  assert.deepEqual(parseCatalogScopedQuery("QQ 音乐 稻香"), {
    provider: "qq",
    query: "稻香",
  });
  assert.deepEqual(parseCatalogScopedQuery("[netease] 海阔天空"), {
    provider: "netease",
    query: "海阔天空",
  });
  assert.equal(parseCatalogScopedQuery("QQ飞车主题曲"), null);
  assert.equal(parseCatalogScopedQuery("网易云"), null);
});

test("maps platform-scoped search results to conservative Spotify matches", async () => {
  const spotifySearches: string[] = [];
  const spotify: SpotifyCatalogPort = {
    async searchTracks(query) {
      spotifySearches.push(query);
      return [SPOTIFY_TRACK];
    },
    async resolveTrack() {
      throw new Error("not expected");
    },
  };
  const netease = fakeCatalog("netease", SOURCE);
  const router = new MusicCatalogRouter(spotify, { catalogs: { netease } });

  const results = await router.searchTracks("网易云 晴天 周杰伦", false, 10);

  assert.deepEqual(spotifySearches, ["晴天 周杰伦"]);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.uri, SPOTIFY_TRACK.uri);
  assert.deepEqual(results[0]?.catalog_source, {
    provider: "netease",
    id: SOURCE.id,
    name: SOURCE.name,
    artists: SOURCE.artists,
    externalUrl: SOURCE.externalUrl,
  });
  assert.equal(SPOTIFY_TRACK.catalog_source, undefined, "cached Spotify objects must not be mutated");
});

test("resolves a QQ share link before matching it to Spotify", async () => {
  const qqSource: ExternalCatalogTrack = {
    ...SOURCE,
    provider: "qq",
    id: "003aAYrm3GE0Ac",
    externalUrl: "https://y.qq.com/n/ryqq/songDetail/003aAYrm3GE0Ac",
  };
  let fetchedId = "";
  const qq: ExternalMusicCatalog = {
    provider: "qq",
    async searchTracks() {
      return [];
    },
    async getTrack(id) {
      fetchedId = id;
      return qqSource;
    },
  };
  const spotify: SpotifyCatalogPort = {
    async searchTracks() {
      return [SPOTIFY_TRACK];
    },
    async resolveTrack() {
      throw new Error("not expected");
    },
  };
  const router = new MusicCatalogRouter(spotify, { catalogs: { qq } });

  const result = await router.resolveTrack(
    "https://y.qq.com/n/ryqq/songDetail/003aAYrm3GE0Ac",
    false,
  );

  assert.equal(fetchedId, "003aAYrm3GE0Ac");
  assert.equal(result.catalog_source?.provider, "qq");
});

test("does not map a same-title result from a different artist", async () => {
  const spotify: SpotifyCatalogPort = {
    async searchTracks() {
      return [{
        ...SPOTIFY_TRACK,
        artists: [{ id: "other", name: "其他歌手" }],
      }];
    },
    async resolveTrack() {
      throw new Error("not expected");
    },
  };
  const router = new MusicCatalogRouter(spotify, {
    catalogs: { netease: fakeCatalog("netease", SOURCE) },
  });

  await assert.rejects(
    router.searchTracks("网易云 晴天", false, 5),
    (error: unknown) => error instanceof UserVisibleError
      && error.code === "CATALOG_TRACK_UNAVAILABLE_ON_SPOTIFY",
  );
});

test("does not collapse a different same-artist version without a close duration", async () => {
  const liveSource: ExternalCatalogTrack = {
    ...SOURCE,
    name: "晴天（现场版）",
    durationMs: 330_000,
  };
  const spotify: SpotifyCatalogPort = {
    async searchTracks() {
      return [SPOTIFY_TRACK];
    },
    async resolveTrack() {
      throw new Error("not expected");
    },
  };
  const router = new MusicCatalogRouter(spotify, {
    catalogs: { netease: fakeCatalog("netease", liveSource) },
  });

  await assert.rejects(
    router.searchTracks("网易云 晴天现场版", false, 5),
    (error: unknown) => error instanceof UserVisibleError
      && error.code === "CATALOG_TRACK_UNAVAILABLE_ON_SPOTIFY",
  );
});

test("keeps ordinary searches and Spotify links on the existing Spotify client", async () => {
  const calls: string[] = [];
  const spotify: SpotifyCatalogPort = {
    async searchTracks(query) {
      calls.push(`search:${query}`);
      return [SPOTIFY_TRACK];
    },
    async resolveTrack(input) {
      calls.push(`resolve:${input}`);
      return SPOTIFY_TRACK;
    },
  };
  const router = new MusicCatalogRouter(spotify);

  assert.deepEqual(await router.searchTracks("晴天 周杰伦", false, 5), [SPOTIFY_TRACK]);
  await router.resolveTrack("spotify:track:4uLU6hMCjMI75M1A2tKUQC", false);
  assert.deepEqual(calls, [
    "search:晴天 周杰伦",
    "resolve:spotify:track:4uLU6hMCjMI75M1A2tKUQC",
  ]);
});

function fakeCatalog(
  provider: "netease" | "qq",
  track: ExternalCatalogTrack,
): ExternalMusicCatalog {
  return {
    provider,
    async searchTracks() {
      return [track];
    },
    async getTrack() {
      return track;
    },
  };
}
