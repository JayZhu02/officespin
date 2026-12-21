import assert from "node:assert/strict";
import test from "node:test";

import {
  AppleMusicCatalog,
  BilibiliMusicCatalog,
  KugouMusicCatalog,
  KuwoMusicCatalog,
  YoutubeMusicCatalog,
  parseVideoMusicTitle,
} from "../src/external-music-catalog.js";
import {
  MusicCatalogRouter,
  parseCatalogScopedQuery,
  providerLabel,
} from "../src/music-catalog-router.js";
import { parseMusicTrackReference } from "../src/music-track-reference.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

test("parses track links and scoped search prefixes across all 8 music platforms", () => {
  assert.deepEqual(
    parseMusicTrackReference("https://music.apple.com/cn/album/fantasy/1440751234?i=1440751999"),
    { provider: "apple", id: "1440751999" },
  );
  assert.deepEqual(
    parseMusicTrackReference("https://music.apple.com/us/song/yellow/1122773680"),
    { provider: "apple", id: "1122773680" },
  );
  assert.deepEqual(
    parseMusicTrackReference("https://www.kugou.com/song/#hash=0123456789abcdef0123456789abcdef"),
    { provider: "kugou", id: "0123456789ABCDEF0123456789ABCDEF" },
  );
  assert.deepEqual(
    parseMusicTrackReference("https://www.kuwo.cn/play_detail/228908"),
    { provider: "kuwo", id: "228908" },
  );
  assert.deepEqual(
    parseMusicTrackReference("https://www.bilibili.com/video/BV1xx411c7mD"),
    { provider: "bilibili", id: "BV1xx411c7mD" },
  );
  assert.deepEqual(
    parseMusicTrackReference("https://www.bilibili.com/audio/au123456"),
    { provider: "bilibili", id: "au123456" },
  );
  assert.deepEqual(
    parseMusicTrackReference("https://music.youtube.com/watch?v=yKNxeF4KMsY"),
    { provider: "youtube", id: "yKNxeF4KMsY" },
  );
  assert.deepEqual(
    parseMusicTrackReference("https://youtu.be/yKNxeF4KMsY"),
    { provider: "youtube", id: "yKNxeF4KMsY" },
  );

  assert.deepEqual(parseCatalogScopedQuery("Apple Music 晴天"), { provider: "apple", query: "晴天" });
  assert.deepEqual(parseCatalogScopedQuery("酷狗 稻香 周杰伦"), { provider: "kugou", query: "稻香 周杰伦" });
  assert.deepEqual(parseCatalogScopedQuery("酷我 七里香"), { provider: "kuwo", query: "七里香" });
  assert.deepEqual(parseCatalogScopedQuery("B站 富士山下"), { provider: "bilibili", query: "富士山下" });
  assert.equal(providerLabel("apple"), "Apple Music");
  assert.equal(providerLabel("kugou"), "酷狗音乐");
  assert.equal(providerLabel("kuwo"), "酷我音乐");
  assert.equal(providerLabel("bilibili"), "B站音乐");
  assert.equal(providerLabel("youtube"), "YouTube Music");
});

test("parses music titles and artists from video titles and Topic channels", () => {
  assert.deepEqual(parseVideoMusicTitle("周杰伦 - 晴天 (Official MV)"), {
    name: "晴天",
    artists: ["周杰伦"],
  });
  assert.deepEqual(parseVideoMusicTitle("【高清MV】陈奕迅《富士山下》"), {
    name: "富士山下",
    artists: ["陈奕迅"],
  });
  assert.deepEqual(parseVideoMusicTitle("Yellow", "Coldplay - Topic"), {
    name: "Yellow",
    artists: ["Coldplay - Topic"],
  });
});

test("resolves Apple Music, KuGou, KuWo, Bilibili, and YouTube Music tracks and matches conservatively to Spotify", async () => {
  const apple = new AppleMusicCatalog({
    httpClient: async () => ({
      status: 200,
      data: {
        results: [
          {
            wrapperType: "track",
            trackId: 1440751999,
            trackName: "愛在西元前",
            artistName: "Jay Chou",
            collectionName: "Fantasy",
            trackTimeMillis: 234_000,
            trackViewUrl: "https://music.apple.com/cn/album/fantasy/1440751234?i=1440751999",
          },
        ],
      },
    }),
  });
  const kugou = new KugouMusicCatalog({
    httpClient: async () => ({
      status: 200,
      data: {
        data: {
          info: [
            {
              hash: "0123456789ABCDEF0123456789ABCDEF",
              songname: "晴天",
              singername: "周杰伦",
              album_name: "叶惠美",
              duration: 269,
            },
          ],
        },
      },
    }),
  });
  const kuwo = new KuwoMusicCatalog({
    httpClient: async () => ({
      status: 200,
      data: {
        data: {
          songinfo: {
            songName: "晴天",
            artist: "周杰伦",
            album: "叶惠美",
            duration: "269",
          },
        },
      },
    }),
  });
  const bilibili = new BilibiliMusicCatalog({
    httpClient: async () => ({
      status: 200,
      data: {
        data: {
          bvid: "BV1xx411c7mD",
          title: "【MV】周杰伦 - 晴天",
          owner: { name: "音乐搬运" },
          duration: 269,
        },
      },
    }),
  });
  const youtube = new YoutubeMusicCatalog({
    httpClient: async () => ({
      status: 200,
      data: {
        title: "Yellow (Official Video)",
        author_name: "Coldplay - Topic",
      },
    }),
  });

  const spotifyTracks: SpotifyTrack[] = [
    {
      id: "sp_ai",
      uri: "spotify:track:sp_ai",
      name: "愛在西元前",
      duration_ms: 234_000,
      explicit: false,
      artists: [{ id: "a1", name: "Jay Chou" }],
      album: { name: "Fantasy" },
    },
    {
      id: "sp_qt",
      uri: "spotify:track:sp_qt",
      name: "晴天",
      duration_ms: 269_000,
      explicit: false,
      artists: [{ id: "a1", name: "Jay Chou" }],
      album: { name: "葉惠美" },
    },
    {
      id: "sp_yellow",
      uri: "spotify:track:sp_yellow",
      name: "Yellow",
      duration_ms: 266_000,
      explicit: false,
      artists: [{ id: "a2", name: "Coldplay" }],
      album: { name: "Parachutes" },
    },
  ];

  const router = new MusicCatalogRouter(
    {
      searchTracks: async () => spotifyTracks,
      resolveTrack: async () => spotifyTracks[0]!,
    },
    { catalogs: { apple, kugou, kuwo, bilibili, youtube } },
  );

  const fromApple = await router.resolveTrack(
    "https://music.apple.com/cn/album/fantasy/1440751234?i=1440751999",
    false,
  );
  assert.equal(fromApple.id, "sp_ai");
  assert.equal(fromApple.catalog_source?.provider, "apple");

  const fromKugou = await router.searchTracks("酷狗 晴天 周杰伦", false, 5);
  assert.equal(fromKugou[0]?.id, "sp_qt");
  assert.equal(fromKugou[0]?.catalog_source?.provider, "kugou");

  const fromKuwo = await router.resolveTrack("https://www.kuwo.cn/play_detail/228908", false);
  assert.equal(fromKuwo.id, "sp_qt");
  assert.equal(fromKuwo.catalog_source?.provider, "kuwo");

  const fromBili = await router.resolveTrack("https://www.bilibili.com/video/BV1xx411c7mD", false);
  assert.equal(fromBili.id, "sp_qt");
  assert.equal(fromBili.catalog_source?.provider, "bilibili");

  const fromYt = await router.resolveTrack("https://music.youtube.com/watch?v=yKNxeF4KMsY", false);
  assert.equal(fromYt.id, "sp_yellow");
  assert.equal(fromYt.catalog_source?.provider, "youtube");
});
