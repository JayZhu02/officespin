import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSpotifyQueryVariants,
  expandArtistAliases,
  formatChineseArtistDisplayName,
  formatChineseArtistsList,
  replaceChineseArtistsWithEnglish,
  toSimplifiedChinese,
  toTraditionalChinese,
} from "../src/chinese-music-matching.js";
import { UserVisibleError } from "../src/errors.js";
import { MusicCatalogRouter, type SpotifyCatalogPort } from "../src/music-catalog-router.js";
import type { SpotifyTrack } from "../src/spotify-types.js";
import { hasStrongTrackMatch, rankTracks } from "../src/track-ranking.js";

function sampleTrack(id: string, name: string, artist: string, album = "Album"): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: 230_000,
    explicit: false,
    artists: [{ id: `artist-${id}`, name: artist }],
    album: { name: album },
  };
}

test("converts Simplified <-> Traditional Chinese and expands Chinese/English artist aliases", () => {
  assert.equal(toTraditionalChinese("爱在西元前 周杰伦"), "愛在西元前 周杰倫");
  assert.equal(toSimplifiedChinese("愛在西元前 後來 修煉愛情"), "爱在西元前 后来 修炼爱情");
  assert.equal(replaceChineseArtistsWithEnglish("爱在西元前 周杰伦"), "爱在西元前 Jay Chou");
  assert.ok(expandArtistAliases("Jay Chou").includes("周杰伦"));
  assert.ok(expandArtistAliases("周杰伦").includes("jaychou"));
  assert.ok(expandArtistAliases("草东没有派对").includes("nopartyforcaodong"));

  const variants = buildSpotifyQueryVariants("爱在西元前 周杰伦");
  assert.equal(variants[0], "爱在西元前 周杰伦");
  assert.equal(variants[1], "愛在西元前 Jay Chou");
  assert.ok(variants.includes("愛在西元前 周杰倫"));
  assert.deepEqual(buildSpotifyQueryVariants("Yellow Coldplay"), ["Yellow Coldplay"]);
});

test("ranks Traditional Chinese title + English artist above unrelated simplified covers", () => {
  const studioOriginal = sampleTrack("orig", "愛在西元前", "Jay Chou", "Fantasy");
  const cover = sampleTrack("cover", "爱在西元前 (翻唱)", "Random Cover");
  const ranked = rankTracks("爱在西元前 周杰伦", [cover, studioOriginal]);
  assert.equal(ranked[0]?.id, "orig");
  assert.equal(hasStrongTrackMatch("爱在西元前 周杰伦", [studioOriginal]), true);
  assert.equal(hasStrongTrackMatch("爱在西元前 周杰伦", [cover]), false);
});

test("MusicCatalogRouter automatically falls back to Traditional + English artist variants on Spotify miss", async () => {
  const queries: string[] = [];
  const jayTrack = sampleTrack("jay-1", "愛在西元前", "Jay Chou", "范特西");
  const spotify: SpotifyCatalogPort = {
    async searchTracks(query) {
      queries.push(query);
      if (query === "愛在西元前 Jay Chou") return [jayTrack];
      throw new UserVisibleError("not found", "TRACK_NOT_FOUND");
    },
    async resolveTrack() {
      throw new Error("not expected");
    },
  };
  const router = new MusicCatalogRouter(spotify);

  const results = await router.searchTracks("爱在西元前 周杰伦", false, 10);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.id, "jay-1");
  assert.deepEqual(queries, ["爱在西元前 周杰伦", "愛在西元前 Jay Chou"]);
});

test("MusicCatalogRouter matches NetEase Simplified tracks against Spotify Traditional/English tracks", async () => {
  const jayTrack = sampleTrack("jay-2", "愛在西元前", "Jay Chou", "范特西");
  const spotify: SpotifyCatalogPort = {
    async searchTracks(query) {
      if (query === "愛在西元前 Jay Chou") return [jayTrack];
      return [];
    },
    async resolveTrack() {
      throw new Error("not expected");
    },
  };
  const router = new MusicCatalogRouter(spotify, {
    catalogs: {
      netease: {
        provider: "netease",
        async searchTracks() {
          return [
            {
              provider: "netease",
              id: "185700",
              name: "爱在西元前",
              artists: ["周杰伦"],
              album: "范特西",
              durationMs: 230_000,
              externalUrl: "https://music.163.com/song?id=185700",
            },
          ];
        },
        async getTrack() {
          return undefined;
        },
      },
    },
  });

  const results = await router.searchTracks("网易云 爱在西元前 周杰伦", false, 5);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.id, "jay-2");
  assert.equal(results[0]?.catalog_source?.provider, "netease");
});

test("formats Chinese artists (English Spotify names and Traditional Chinese) into Simplified Chinese while keeping Western artists unchanged", () => {
  assert.equal(formatChineseArtistDisplayName("Jay Chou"), "周杰伦");
  assert.equal(formatChineseArtistDisplayName("周杰倫"), "周杰伦");
  assert.equal(formatChineseArtistDisplayName("G.E.M."), "邓紫棋");
  assert.equal(formatChineseArtistDisplayName("No Party For Cao Dong"), "草东没有派对");
  assert.equal(formatChineseArtistDisplayName("劉若英"), "刘若英");
  assert.equal(formatChineseArtistDisplayName("Coldplay"), "Coldplay");
  assert.equal(
    formatChineseArtistsList([{ name: "Jay Chou" }, { name: "Eason Chan" }, { name: "Coldplay" }]),
    "周杰伦、陈奕迅、Coldplay",
  );
  assert.equal(formatChineseArtistsList("JJ Lin、G.E.M."), "林俊杰、邓紫棋");
});
