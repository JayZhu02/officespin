import assert from "node:assert/strict";
import test from "node:test";

import type { AppConfig } from "../src/config.js";
import { UserVisibleError } from "../src/errors.js";
import {
  JukeboxService,
  MOOD_PLAYLIST_PRESETS,
  formatDuration,
} from "../src/jukebox-service.js";
import type { MusicCatalogPort } from "../src/music-catalog-router.js";
import type { RequestLedger } from "../src/request-ledger.js";
import type { SpotifyClient } from "../src/spotify-client.js";
import type { SpotifyDevice, SpotifyTrack } from "../src/spotify-types.js";

const config: AppConfig = {
  dingtalk: {
    clientId: "test",
    clientSecret: "test",
    adminUserIds: new Set<string>(),
    maxQueuedMessages: 100,
    busyReplyCooldownMs: 60_000,
  },
  spotify: {
    clientId: "test",
    clientSecret: "test",
    redirectUri: "http://127.0.0.1:3000/auth/spotify/callback",
  },
  server: { host: "127.0.0.1", port: 3000 },
  policy: {
    allowExplicit: false,
    duplicateWindowMinutes: 180,
    searchResultMinutes: 10,
  },
  dataDir: ".",
};

const device: SpotifyDevice = {
  id: "device-1",
  is_active: true,
  is_private_session: false,
  is_restricted: false,
  name: "办公室音箱",
  type: "Computer",
  volume_percent: 35,
};

function searchTrack(
  id: string,
  name: string,
  artist: string,
  album: string,
): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: 210_000,
    explicit: false,
    artists: [{ id: `artist-${id}`, name: artist }],
    album: { name: album },
  };
}

function permissiveLedger(records: SpotifyTrack[] = []): RequestLedger {
  return {
    assertTrackNotDuplicate() {},
    async record(_userId: string, _userName: string, track: SpotifyTrack) {
      records.push(track);
    },
  } as unknown as RequestLedger;
}

test("formats Spotify durations as unpadded minutes and padded seconds", () => {
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(999), "0:00");
  assert.equal(formatDuration(1_000), "0:01");
  assert.equal(formatDuration(61_999), "1:01");
  assert.equal(formatDuration(3_661_000), "61:01");
});

test("clamps negative durations to zero", () => {
  assert.equal(formatDuration(-1), "0:00");
  assert.equal(formatDuration(-60_000), "0:00");
});

test("allows a regular user to skip the current track", async () => {
  let skipCalls = 0;
  const spotify = {
    async skipToNext() {
      skipCalls += 1;
    },
  } as unknown as SpotifyClient;
  const ledger = {} as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config);

  const reply = await service.execute(
    { kind: "skip" },
    { userId: "regular-user", userName: "普通用户" },
  );

  assert.equal(skipCalls, 1);
  assert.match(reply, /下一首/);
});

test("returns the platform-scoped sender id for administrator setup", async () => {
  const service = new JukeboxService({} as SpotifyClient, permissiveLedger(), config);
  const reply = await service.execute(
    { kind: "identity" },
    {
      platform: "feishu",
      userId: "ou_admin_candidate",
      userName: "Admin",
      conversationId: "feishu:oc_chat",
    },
  );
  assert.equal(reply, "飞书 Open ID：ou_admin_candidate");
});

test("reports Spotify sync and DingTalk backlog without identifiers", async () => {
  const now = Date.UTC(2026, 6, 22, 3, 0, 0);
  const spotify = {
    getSyncState() {
      return {
        status: "offline",
        lastSuccessfulAt: new Date(now - 90_000).toISOString(),
        resourceLastSuccessfulAt: {
          playback: new Date(now - 90_000).toISOString(),
          queue: null,
          devices: null,
        },
        nextCheckAt: new Date(now + 5_000).toISOString(),
        nextRetryAt: new Date(now + 30_000).toISOString(),
        consecutiveFailures: 3,
        staleResources: ["playback", "queue", "devices"],
      };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, {} as RequestLedger, config, {
    now: () => now,
    getDingTalkState: () => ({
      connected: false,
      reconnecting: true,
      queuedMessages: 7,
      droppedMessages: 2,
      status: "reconnecting",
    }),
  });

  const reply = await service.execute(
    { kind: "status" },
    { userId: "raw-user-id", userName: "Alice", conversationId: "raw-group-id" },
  );

  assert.match(reply, /Spotify 暂不可达/);
  assert.match(reply, /最后同步：2 分钟前/);
  assert.match(reply, /下次 API 重试：30 秒后/);
  assert.match(reply, /钉钉：重连中 · 积压 7 · 已丢弃 2/);
  assert.doesNotMatch(reply, /raw-user-id|raw-group-id/);
});

test("cancels only the requesting user's pending search selection", async () => {
  const candidate = searchTrack("candidate", "Candidate", "Artist", "Album");
  const spotify = {
    async searchTracks() {
      return [candidate];
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);
  const context = { userId: "user-1", userName: "Alice", conversationId: "group-1" };

  await service.execute({ kind: "search", query: "Candidate" }, context);
  assert.match(await service.execute({ kind: "cancelSelection" }, context), /已取消/);
  await assert.rejects(
    service.execute({ kind: "select", index: 1 }, context),
    (error: unknown) =>
      error instanceof UserVisibleError && error.code === "SEARCH_SESSION_NOT_FOUND",
  );
  assert.match(await service.execute({ kind: "cancelSelection" }, context), /没有待选择/);
});

test("invalidates old candidates as soon as a new explicit search starts", async () => {
  const candidate = searchTrack("candidate", "Candidate", "Artist", "Album");
  let fail = false;
  const spotify = {
    async searchTracks() {
      if (fail) throw new UserVisibleError("search failed", "SPOTIFY_NETWORK");
      return [candidate];
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);
  const context = { userId: "user-1", userName: "Alice", conversationId: "group-1" };

  await service.execute({ kind: "search", query: "first" }, context);
  fail = true;
  await assert.rejects(service.execute({ kind: "search", query: "second" }, context));
  await assert.rejects(
    service.execute({ kind: "select", index: 1 }, context),
    (error: unknown) =>
      error instanceof UserVisibleError && error.code === "SEARCH_SESSION_NOT_FOUND",
  );
});

test("uses the shared queue projection for requester and ETA details", async () => {
  const current = searchTrack("current", "Current", "Artist", "Album");
  current.duration_ms = 60_000;
  const upcoming = searchTrack("upcoming", "Upcoming", "Artist", "Album");
  const spotify = {
    async getPlaybackState() {
      return { is_playing: true, progress_ms: 30_000, item: current };
    },
    async getQueue() {
      return { currently_playing: current, queue: [upcoming] };
    },
  } as unknown as SpotifyClient;
  const ledger = {
    matchQueueRequests() {
      return [{ requestedByName: "Alice", requestedAt: 1_000 }];
    },
  } as unknown as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config);

  const reply = await service.execute(
    { kind: "queue" },
    { userId: "user-1", userName: "Alice" },
  );
  assert.match(reply, /1\. Upcoming — Artist · 由 Alice 点 · 不到 1 分钟后/);
});

test("reports the queue position and estimated wait after adding a track", async () => {
  const current = searchTrack("current", "Current", "Artist", "Album");
  current.duration_ms = 300_000;
  const ahead = searchTrack("ahead", "Ahead", "Artist", "Album");
  ahead.duration_ms = 120_000;
  const requested = searchTrack("requested", "Requested", "Artist", "Album");

  const spotify = {
    async searchTracks() {
      return [requested];
    },
    async addToQueue() {
      return device;
    },
    async getPlaybackState() {
      return { is_playing: true, progress_ms: 120_000, item: current };
    },
    async getQueue() {
      return { currently_playing: current, queue: [ahead, requested] };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);

  const reply = await service.execute(
    { kind: "request", query: "Requested" },
    { userId: "user-1", userName: "Alice" },
  );

  assert.match(reply, /预计第 2 首轮到，约 5 分钟后播放/);
});

test("does not report a queue position when the requested URI is repeated", async () => {
  const current = searchTrack("current", "Current", "Artist", "Album");
  const requested = searchTrack("requested", "Requested", "Artist", "Album");
  const ahead = searchTrack("ahead", "Ahead", "Artist", "Album");
  ahead.duration_ms = 90_000;

  const spotify = {
    async searchTracks() {
      return [requested];
    },
    async addToQueue() {
      return device;
    },
    async getPlaybackState() {
      return { is_playing: true, progress_ms: current.duration_ms, item: current };
    },
    async getQueue() {
      return {
        currently_playing: current,
        queue: [{ ...requested }, ahead, { ...requested }],
      };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);

  const reply = await service.execute(
    { kind: "request", query: "Requested" },
    { userId: "user-1", userName: "Alice" },
  );

  assert.match(reply, /排队信息暂不可用/);
  assert.doesNotMatch(reply, /预计第 \d+ 首/);
});

test("returns the existing unique queue position for a recent duplicate without enqueueing", async () => {
  const requested = searchTrack("requested", "Requested", "Artist", "Album");
  let enqueueCalls = 0;
  const spotify = {
    async searchTracks() {
      return [requested];
    },
    async addToQueue() {
      enqueueCalls += 1;
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [requested] };
    },
  } as unknown as SpotifyClient;
  const ledger = {
    assertTrackNotDuplicate() {
      throw new UserVisibleError("最近已经点过了", "DUPLICATE_TRACK");
    },
    matchQueueRequests() {
      return [{ requestedByName: "Bob", requestedAt: 1_000 }];
    },
  } as unknown as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config, { now: () => 2_000 });

  const reply = await service.execute(
    { kind: "request", query: "Requested" },
    { userId: "user-1", userName: "Alice" },
  );

  assert.equal(enqueueCalls, 0);
  assert.match(reply, /已经在队列中，由 Bob 点播/);
  assert.match(reply, /当前第 1 首/);
  assert.match(reply, /等待时间暂不可用/);
});

test("keeps the conservative duplicate warning when queue attribution is ambiguous", async () => {
  const requested = searchTrack("requested", "Requested", "Artist", "Album");
  let enqueueCalls = 0;
  const spotify = {
    async searchTracks() {
      return [requested];
    },
    async addToQueue() {
      enqueueCalls += 1;
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [requested, { ...requested }] };
    },
  } as unknown as SpotifyClient;
  const ledger = {
    assertTrackNotDuplicate() {
      throw new UserVisibleError("最近已经点过了", "DUPLICATE_TRACK");
    },
    matchQueueRequests() {
      return [null, null];
    },
  } as unknown as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config);

  await assert.rejects(
    service.execute(
      { kind: "request", query: "Requested" },
      { userId: "user-1", userName: "Alice" },
    ),
    (error: unknown) => error instanceof UserVisibleError && error.code === "DUPLICATE_TRACK",
  );
  assert.equal(enqueueCalls, 0);
});

test("keeps the queue position but reports an unknown wait when playback is unavailable", async () => {
  const ahead = searchTrack("ahead", "Ahead", "Artist", "Album");
  ahead.duration_ms = 60_000;
  const requested = searchTrack("requested", "Requested", "Artist", "Album");

  const spotify = {
    async searchTracks() {
      return [requested];
    },
    async addToQueue() {
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [ahead, requested] };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);

  const reply = await service.execute(
    { kind: "request", query: "Requested" },
    { userId: "user-1", userName: "Alice" },
  );

  assert.match(reply, /预计第 2 首轮到，等待时间暂不可用/);
  assert.doesNotMatch(reply, /不到 1 分钟|约 1 分钟/);
});

test("falls back when the queue is empty after adding a track", async () => {
  const requested = searchTrack("requested", "Requested", "Artist", "Album");
  const spotify = {
    async searchTracks() {
      return [requested];
    },
    async addToQueue() {
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [] };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);

  const reply = await service.execute(
    { kind: "request", query: "Requested" },
    { userId: "user-1", userName: "Alice" },
  );

  assert.match(reply, /排队信息暂不可用/);
});

test("keeps the request successful when queue information lookup fails", async () => {
  const requested = searchTrack("requested", "Requested", "Artist", "Album");
  const records: SpotifyTrack[] = [];
  const spotify = {
    async searchTracks() {
      return [requested];
    },
    async addToQueue() {
      return device;
    },
    async getPlaybackState() {
      throw new Error("player lookup failed");
    },
    async getQueue() {
      return { currently_playing: null, queue: [requested] };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(records), config);

  const reply = await service.execute(
    { kind: "request", query: "Requested" },
    { userId: "user-1", userName: "Alice" },
  );

  assert.deepEqual(records.map((track) => track.id), [requested.id]);
  assert.match(reply, /Requested/);
  assert.match(reply, /排队信息暂不可用/);
});

test("reports success with a warning when the queued request cannot be persisted", async () => {
  const requested = searchTrack("requested", "Requested", "Artist", "Album");
  let addCalls = 0;
  const spotify = {
    async searchTracks() {
      return [requested];
    },
    async addToQueue() {
      addCalls += 1;
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [requested] };
    },
  } as unknown as SpotifyClient;
  const ledger = {
    assertTrackNotDuplicate() {},
    async record() {
      return { persisted: false };
    },
  } as unknown as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config);

  const reply = await service.execute(
    { kind: "request", query: "Requested" },
    { userId: "user-1", userName: "Alice" },
  );

  assert.equal(addCalls, 1);
  assert.match(reply, /已加入播放队列/);
  assert.match(reply, /本地点歌记录暂未保存/);
  assert.match(reply, /请勿重复提交/);
});

test("allows one user to queue more than the former three-song limit", async () => {
  const queued: SpotifyTrack[] = [];
  const spotify = {
    async resolveTrack(reference: string) {
      const id = reference.slice(-22);
      return searchTrack(id, `Song ${id}`, "Artist", "Album");
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: queued.slice(-1) };
    },
  } as unknown as SpotifyClient;
  const ledger = {
    assertTrackNotDuplicate() {},
    async record() {
      return { persisted: true };
    },
  } as unknown as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config);
  const context = { userId: "user-1", userName: "Alice" };

  for (let index = 1; index <= 4; index += 1) {
    const id = String(index).padStart(22, "0");
    const reply = await service.execute(
      { kind: "request", query: `spotify:track:${id}` },
      context,
    );
    assert.match(reply, /已加入播放队列/);
  }

  assert.equal(queued.length, 4);
});

test("shows numbered search results and queues the selected track", async () => {
  const first = searchTrack("track-1", "晴天", "周杰伦", "叶惠美");
  const second = searchTrack("track-2", "晴天（现场版）", "五月天", "现场人生");
  const queued: SpotifyTrack[] = [];
  const searchCalls: Array<[string, boolean, number]> = [];
  let duplicateChecks = 0;
  const records: SpotifyTrack[] = [];

  const spotify = {
    async searchTracks(query: string, allowExplicit: boolean, limit: number) {
      searchCalls.push([query, allowExplicit, limit]);
      return [first, second];
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [second] };
    },
  } as unknown as SpotifyClient;
  const ledger = {
    assertTrackNotDuplicate(track: SpotifyTrack) {
      duplicateChecks += 1;
      assert.equal(track.id, second.id);
    },
    async record(_userId: string, _userName: string, track: SpotifyTrack) {
      records.push(track);
    },
  } as unknown as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config);
  const context = {
    userId: "user-1",
    userName: "Alice",
    conversationId: "group-1",
  };

  const resultsReply = await service.execute({ kind: "search", query: "晴天" }, context);

  assert.deepEqual(searchCalls, [["晴天", false, 10]]);
  assert.match(resultsReply, /1\.\s+晴天\s+—\s+周杰伦\s+—\s+叶惠美/);
  assert.match(resultsReply, /2\.\s+晴天（现场版）\s+—\s+五月天\s+—\s+现场人生/);
  assert.match(resultsReply, /· 3:30/);
  assert.equal(queued.length, 0);

  const selectedReply = await service.execute({ kind: "select", index: 2 }, context);

  assert.deepEqual(queued.map((track) => track.id), [second.id]);
  assert.deepEqual(records.map((track) => track.id), [second.id]);
  assert.equal(duplicateChecks, 1);
  assert.match(selectedReply, /已加入播放队列/);
  assert.match(selectedReply, /晴天（现场版）/);
  assert.match(selectedReply, /办公室音箱/);
});

test("resolves a Spotify link directly without running a keyword search", async () => {
  const requested = searchTrack(
    "4uLU6hMCjMI75M1A2tKUQC",
    "Never Gonna Give You Up",
    "Rick Astley",
    "Whenever You Need Somebody",
  );
  let resolveCalls = 0;
  let searchCalls = 0;
  const spotify = {
    async resolveTrack() {
      resolveCalls += 1;
      return requested;
    },
    async searchTracks() {
      searchCalls += 1;
      return [requested];
    },
    async addToQueue() {
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [requested] };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);

  const reply = await service.execute(
    {
      kind: "request",
      query: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=test",
    },
    { userId: "user-1", userName: "Alice" },
  );

  assert.equal(resolveCalls, 1);
  assert.equal(searchCalls, 0);
  assert.match(reply, /已加入播放队列/);
});

test("routes 网易云 links through the catalog matcher and reports their source", async () => {
  const requested: SpotifyTrack = {
    ...searchTrack("matched", "晴天", "周杰伦", "叶惠美"),
    catalog_source: {
      provider: "netease",
      id: "185709",
      name: "晴天",
      artists: ["周杰伦"],
      externalUrl: "https://music.163.com/song?id=185709",
    },
  };
  let resolveCalls = 0;
  const catalog: MusicCatalogPort = {
    async resolveTrack() {
      resolveCalls += 1;
      return requested;
    },
    async searchTracks() {
      throw new Error("not expected");
    },
  };
  const spotify = {
    async addToQueue() {
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [requested] };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config, { catalog });

  const reply = await service.execute(
    { kind: "request", query: "https://music.163.com/song?id=185709" },
    { userId: "user-1", userName: "Alice" },
  );

  assert.equal(resolveCalls, 1);
  assert.match(reply, /来源：网易云音乐（已匹配到 Spotify）/);
  assert.match(reply, /已加入播放队列/);
});

test("searches ten tracks once and directly queues a unique title-and-artist match", async () => {
  const requested = searchTrack("primary", "晴天", "周杰伦", "叶惠美");
  const other = searchTrack("other", "晴天（现场版）", "五月天", "现场人生");
  const searchCalls: Array<[string, boolean, number]> = [];
  const queued: SpotifyTrack[] = [];
  const spotify = {
    async searchTracks(query: string, allowExplicit: boolean, limit: number) {
      searchCalls.push([query, allowExplicit, limit]);
      return [other, requested];
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [requested] };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);

  const reply = await service.execute(
    { kind: "request", query: "晴天 周杰伦" },
    { userId: "user-1", userName: "Alice", conversationId: "group-1" },
  );

  assert.deepEqual(searchCalls, [["晴天 周杰伦", false, 10]]);
  assert.deepEqual(queued.map(({ id }) => id), ["primary"]);
  assert.match(reply, /已加入播放队列/);
});

test("keeps ambiguous keyword candidates isolated to the requesting user", async () => {
  const first = searchTrack("first", "Hello", "Adele", "25");
  const second = searchTrack("second", "Hello", "Lionel Richie", "Can't Slow Down");
  const queued: SpotifyTrack[] = [];
  let searchCalls = 0;
  const spotify = {
    async searchTracks(_query: string, _allowExplicit: boolean, limit: number) {
      searchCalls += 1;
      assert.equal(limit, 10);
      return [first, second];
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: [first] };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);
  const owner = { userId: "user-1", userName: "Alice", conversationId: "group-1" };

  const reply = await service.execute({ kind: "request", query: "Hello" }, owner);

  assert.equal(searchCalls, 1);
  assert.equal(queued.length, 0);
  assert.match(reply, /有多个可能结果/);
  assert.match(reply, /Hello — Adele — 25 · 3:30/);
  await assert.rejects(
    service.execute(
      { kind: "select", index: 1 },
      { userId: "user-2", userName: "Bob", conversationId: "group-1" },
    ),
    (error: unknown) =>
      error instanceof UserVisibleError && error.code === "SEARCH_SESSION_NOT_FOUND",
  );

  await service.execute({ kind: "select", index: 1 }, owner);
  assert.deepEqual(queued.map(({ id }) => id), ["first"]);
});

test("reports recent songs and a conservatively matched queue ETA without quota text", async () => {
  const current = searchTrack("current", "Current", "Artist", "Album");
  current.duration_ms = 300_000;
  const ahead = searchTrack("ahead", "Ahead", "Artist", "Album");
  ahead.duration_ms = 120_000;
  const requested = searchTrack("requested", "Requested", "Artist", "Album");
  const requestedAt = Date.now() - 10_000;
  const spotify = {
    async getPlaybackState() {
      return { is_playing: true, progress_ms: 120_000, item: current };
    },
    async getQueue() {
      return { currently_playing: current, queue: [ahead, requested] };
    },
  } as unknown as SpotifyClient;
  const ledger = {
    getUserSummary() {
      return {
        recentRequests: [
          {
            trackUri: requested.uri,
            trackName: requested.name,
            artists: "Artist",
            requestedAt,
          },
        ],
      };
    },
    findUserQueueRequests() {
      return [{ position: 2, trackUri: requested.uri, requestedAt }];
    },
  } as unknown as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config);

  const reply = await service.execute(
    { kind: "mine" },
    { userId: "user-1", userName: "Alice" },
  );

  assert.doesNotMatch(reply, /额度|剩余|恢复/);
  assert.match(reply, /Requested — Artist/);
  assert.match(reply, /第 2 首 · Requested — Artist · 约 5 分钟后/);
  assert.doesNotMatch(reply, /user-1/);
});

test("executeRich with preferSearchCard always returns search_results for keyword requests and queues via sessionId", async () => {
  const exact = searchTrack("exact-1", "稻香", "周杰伦", "魔杰座");
  const current = searchTrack("current-1", "晴天", "周杰伦", "叶惠美");
  const queued: SpotifyTrack[] = [];
  const spotify = {
    async searchTracks() {
      return [exact];
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
    async getPlaybackState() {
      return { is_playing: true, progress_ms: 60_000, item: current, device };
    },
    async getQueue() {
      return { currently_playing: current, queue: [exact] };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);
  const context = {
    platform: "feishu" as const,
    userId: "ou_alice",
    userName: "Alice",
    conversationId: "feishu:oc_group",
  };

  const searchReply = await service.executeRich(
    { kind: "request", query: "稻香" },
    context,
    { preferSearchCard: true },
  );
  assert.equal(searchReply.kind, "search_results");
  assert.equal(queued.length, 0);
  assert.equal(searchReply.tracks.length, 1);
  assert.ok(searchReply.sessionId);

  const queuedReply = await service.selectSearchCandidateBySession(
    searchReply.sessionId,
    1,
    context,
  );
  assert.equal(queuedReply.kind, "queued");
  assert.equal(queuedReply.alreadyQueued, false);
  assert.equal(queuedReply.deviceName, "办公室音箱");
  assert.equal(queuedReply.position, 1);
  assert.deepEqual(queued.map((item) => item.id), ["exact-1"]);

  // Consumed session reports who picked what instead of an expired-card error.
  await assert.rejects(
    service.selectSearchCandidateBySession(searchReply.sessionId, 1, context),
    (error: unknown) =>
      error instanceof UserVisibleError
      && error.code === "SEARCH_SESSION_ALREADY_PICKED"
      && /Alice/.test(error.message)
      && /稻香/.test(error.message),
  );
});

test("selectSearchCandidateBySession returns alreadyQueued when track is already in queue and supports cancelSearchBySession", async () => {
  const candidate = searchTrack("dup-1", "夜曲", "周杰伦", "十一月的萧邦");
  const current = searchTrack("cur-1", "七里香", "周杰伦", "七里香");
  let duplicate = false;
  const spotify = {
    async searchTracks() {
      return [candidate];
    },
    async getPlaybackState() {
      return { is_playing: true, progress_ms: 30_000, item: current, device };
    },
    async getQueue() {
      return { currently_playing: current, queue: [candidate] };
    },
  } as unknown as SpotifyClient;
  const ledger = {
    assertTrackNotDuplicate() {
      if (duplicate) {
        throw new UserVisibleError("近期已点过", "DUPLICATE_TRACK");
      }
    },
    matchQueueRequests() {
      return [{ requestedByName: "Bob", requestedAt: 1_000 }];
    },
  } as unknown as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config);
  const context = {
    platform: "feishu" as const,
    userId: "ou_alice",
    userName: "Alice",
    conversationId: "feishu:oc_group",
  };

  const first = await service.executeRich(
    { kind: "request", query: "夜曲" },
    context,
    { preferSearchCard: true },
  );
  assert.equal(first.kind, "search_results");

  duplicate = true;
  const existingReply = await service.selectSearchCandidateBySession(first.sessionId, 1, context);
  assert.equal(existingReply.kind, "queued");
  assert.equal(existingReply.alreadyQueued, true);
  assert.equal(existingReply.requestedByName, "Bob");
  assert.equal(existingReply.position, 1);

  const second = await service.executeRich(
    { kind: "search", query: "夜曲" },
    context,
  );
  assert.equal(second.kind, "search_results");
  const cancelReply = service.cancelSearchBySession(second.sessionId);
  assert.equal(cancelReply.kind, "cancelled");
  assert.equal(cancelReply.cancelled, true);

  const repeatCancel = service.cancelSearchBySession(second.sessionId);
  assert.equal(repeatCancel.kind, "cancelled");
  assert.equal(repeatCancel.cancelled, false);
});

test("supports prefix-free Feishu search, 10-track pagination, help replies, and skipper attribution", async () => {
  const tenTracks = Array.from({ length: 10 }, (_, idx) =>
    searchTrack(`track-${idx + 1}`, `晴天 版本 ${idx + 1}`, "周杰伦", "叶惠美"),
  );
  const queued: SpotifyTrack[] = [];
  let skips = 0;
  const spotify = {
    async searchTracks() {
      return tenTracks;
    },
    async resolveTrack(ref: string) {
      const found = tenTracks.find((item) => item.uri === ref);
      if (!found) throw new Error("not found");
      return found;
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
    async skipToNext() {
      skips += 1;
    },
    async getPlaybackState() {
      return undefined;
    },
    async getQueue() {
      return { currently_playing: null, queue: queued.slice(-1) };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), config);
  const context = {
    platform: "feishu" as const,
    userId: "ou_jay",
    userName: "小林",
    conversationId: "feishu:oc_group",
  };

  // Unknown text turns into search card when treatUnknownAsSearch is enabled.
  const searchReply = await service.executeRich(
    { kind: "unknown", original: "晴天 周杰伦" },
    context,
    { preferSearchCard: true, treatUnknownAsSearch: true },
  );
  assert.equal(searchReply.kind, "search_results");
  assert.equal(searchReply.tracks.length, 10);
  assert.equal(searchReply.page, 0);

  // Page 1 shows tracks 6-10 in fallback text and allows selecting index 7.
  const pageTwo = service.getSearchPageBySession(searchReply.sessionId, 1);
  assert.equal(pageTwo.page, 1);
  assert.equal(pageTwo.tracks.length, 10);

  const selectedSeventh = await service.selectSearchCandidateBySession(
    searchReply.sessionId,
    7,
    context,
  );
  assert.equal(selectedSeventh.kind, "queued");
  assert.equal(selectedSeventh.track.id, "track-7");

  // Malformed volume command is NOT hijacked as song search.
  const malformedVolume = await service.executeRich(
    { kind: "unknown", original: "音量 -1" },
    context,
    { preferSearchCard: true, treatUnknownAsSearch: true },
  );
  assert.equal(malformedVolume.kind, "text");
  assert.match(malformedVolume.text, /没看懂/);

  // Help returns structured help reply.
  const helpReply = await service.executeRich({ kind: "help" }, context);
  assert.equal(helpReply.kind, "help");
  assert.equal(helpReply.isAdmin, false);

  // Skip includes the skipper's display name.
  const skipReply = await service.executeRich({ kind: "skip" }, context);
  assert.equal(skips, 1);
  assert.equal(skipReply.kind, "skipped");
  assert.equal(skipReply.text, "⏭️ 由 小林 切到下一首。");

  // Web console helpers search up to 10 tracks and queue by URI.
  const webResults = await service.searchTracksForWeb("晴天");
  assert.equal(webResults.length, 10);
  const webQueued = await service.queueTrackForWeb("spotify:track:track-2", "前台同事");
  assert.equal(webQueued.kind, "queued");
  assert.equal(webQueued.requestedByName, "前台同事");
  assert.equal(queued.at(-1)?.id, "track-2");
});

test("enforces optional skip cooldown for regular users while allowing admins and renders leaderboard", async () => {
  let now = 100_000;
  let skipCalls = 0;
  const spotify = {
    async skipToNext() {
      skipCalls += 1;
    },
  } as unknown as SpotifyClient;
  const ledger = {
    getLeaderboard(_limit = 5, _now = now, period = "all" as const) {
      return {
        period,
        sinceAt: now,
        totalRequests: 3,
        topTracks: [
          {
            trackUri: "spotify:track:t1",
            trackName: "晴天",
            artists: "周杰伦",
            count: 2,
            lastRequestedAt: now,
          },
        ],
        topRequesters: [{ requestedByName: "小林", count: 2 }],
      };
    },
  } as unknown as RequestLedger;
  const cooldownConfig = {
    ...config,
    policy: {
      ...config.policy,
      skipCooldownSeconds: 15,
    },
    feishu: {
      adminUserIds: new Set(["ou_admin"]),
    },
  };
  const service = new JukeboxService(spotify, ledger, cooldownConfig, { now: () => now });
  const regular = { platform: "feishu" as const, userId: "ou_user", userName: "小林" };
  const admin = { platform: "feishu" as const, userId: "ou_admin", userName: "管理员" };

  await service.executeRich({ kind: "skip" }, regular);
  assert.equal(skipCalls, 1);

  now += 5_000;
  await assert.rejects(
    service.executeRich({ kind: "skip" }, regular),
    (error: unknown) => error instanceof UserVisibleError && error.code === "SKIP_COOLDOWN",
  );
  assert.equal(skipCalls, 1);

  // Admin bypasses skip cooldown.
  await service.executeRich({ kind: "skip" }, admin);
  assert.equal(skipCalls, 2);

  // Regular user succeeds once cooldown expires.
  now += 15_000;
  await service.executeRich({ kind: "skip" }, regular);
  assert.equal(skipCalls, 3);

  const board = await service.executeRich({ kind: "leaderboard" }, regular);
  assert.equal(board.kind, "leaderboard");
  assert.equal(board.totalRequests, 3);
  assert.match(board.text, /办公室点歌榜/);
  assert.match(board.text, /晴天/);
  assert.match(board.text, /小林/);
});

test("protects search card cancellation by initiator/admin, queues track URIs, and adjusts volume for admins only", async () => {
  const candidate = searchTrack("t1", "晴天", "周杰伦", "叶惠美");
  const queued: SpotifyTrack[] = [];
  const volumes: number[] = [];
  const spotify = {
    async searchTracks() {
      return [candidate];
    },
    async resolveTrack() {
      return candidate;
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
    async getPlaybackState() {
      return { is_playing: true, progress_ms: 10_000, item: candidate, device: { ...device, volume_percent: 45 } };
    },
    async getQueue() {
      return { currently_playing: candidate, queue: queued };
    },
    async setVolume(percent: number) {
      volumes.push(percent);
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), {
    ...config,
    feishu: { adminUserIds: new Set(["ou_admin"]) },
  });
  const initiator = { platform: "feishu" as const, userId: "ou_alice", userName: "小林" };
  const bystander = { platform: "feishu" as const, userId: "ou_bob", userName: "阿哲" };
  const admin = { platform: "feishu" as const, userId: "ou_admin", userName: "管理员" };

  const searchReply = await service.executeRich(
    { kind: "search", query: "晴天" },
    initiator,
  );
  assert.equal(searchReply.kind, "search_results");
  assert.equal(searchReply.initiatedByName, "小林");

  // Bystander cannot cancel initiator's search card.
  assert.throws(
    () => service.cancelSearchBySession(searchReply.sessionId, { userId: bystander.userId, isAdmin: false }),
    (error: unknown) => error instanceof UserVisibleError && error.code === "CANCEL_FORBIDDEN",
  );
  // Initiator can cancel.
  const cancelled = service.cancelSearchBySession(searchReply.sessionId, { userId: initiator.userId, isAdmin: false });
  assert.equal(cancelled.kind, "cancelled");
  assert.equal(cancelled.cancelled, true);

  // Direct URI requeue works for card buttons.
  const requeued = await service.queueTrackUri(candidate.uri, bystander);
  assert.equal(requeued.kind, "queued");
  assert.equal(requeued.requestedByName, "阿哲");

  // Volume adjustment enforces admin permission.
  await assert.rejects(
    service.adjustVolume(10, bystander),
    (error: unknown) => error instanceof UserVisibleError && error.code === "ADMIN_ONLY",
  );
  const adjusted = await service.adjustVolume(10, admin);
  assert.equal(adjusted.volumePercent, 55);
  assert.deepEqual(volumes, [55]);
});

test("random command picks an unqueued song from recent history", async () => {
  const active = searchTrack("cur", "当前歌", "歌手A", "专辑A");
  const picked = searchTrack("hist", "历史好歌", "歌手B", "专辑B");
  const queued: SpotifyTrack[] = [];
  const spotify = {
    async resolveTrack(uri: string) {
      return uri === picked.uri ? picked : active;
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
    async getPlaybackState() {
      return { is_playing: true, progress_ms: 10_000, item: active, device };
    },
    async getQueue() {
      return { currently_playing: active, queue: [] };
    },
  } as unknown as SpotifyClient;
  const ledger = {
    assertTrackNotDuplicate() {},
    async record() {
      return { persisted: true };
    },
    getRecentHistory() {
      return [
        { trackUri: active.uri, trackName: active.name, artists: "歌手A", requestedByName: "小林", requestedAt: 1_000 },
        { trackUri: picked.uri, trackName: picked.name, artists: "歌手B", requestedByName: "阿哲", requestedAt: 2_000 },
      ];
    },
  } as unknown as RequestLedger;
  const service = new JukeboxService(spotify, ledger, config);

  const reply = await service.executeRich(
    { kind: "random" },
    { platform: "feishu", userId: "ou_u1", userName: "小林" },
  );
  assert.equal(reply.kind, "queued");
  assert.equal(reply.track.id, "hist");
  assert.deepEqual(queued.map((t) => t.id), ["hist"]);
});

test("supports playlist batch queueing and multi-user vote-to-skip with admin bypass", async () => {
  const pool = [
    searchTrack("p1", "Lo-Fi 1", "Artist 1", "Album"),
    searchTrack("p2", "Lo-Fi 2", "Artist 2", "Album"),
    searchTrack("p3", "Lo-Fi 3", "Artist 3", "Album"),
    searchTrack("p4", "Lo-Fi 4", "Artist 4", "Album"),
  ];
  const queued: SpotifyTrack[] = [];
  let skips = 0;
  const spotify = {
    async searchTracks() {
      return pool;
    },
    async getPlaylistTracks() {
      return { name: "办公室午休", tracks: pool };
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
    async skipToNext() {
      skips += 1;
    },
    async getPlaybackState() {
      return { is_playing: true, progress_ms: 10_000, item: pool[0]!, device };
    },
    async getQueue() {
      return { currently_playing: pool[0]!, queue: queued };
    },
  } as unknown as SpotifyClient;
  const service = new JukeboxService(spotify, permissiveLedger(), {
    ...config,
    policy: { ...config.policy, skipVoteThreshold: 2 },
    feishu: { adminUserIds: new Set(["ou_admin"]) },
  });

  // Mood preset queues 3 tracks.
  const moodReply = await service.executeRich(
    { kind: "playlist", query: "轻音乐" },
    { platform: "feishu", userId: "ou_u1", userName: "小林", conversationId: "feishu:oc_1" },
  );
  assert.equal(moodReply.kind, "batch_queued");
  assert.equal(moodReply.tracks.length, 3);
  assert.equal(queued.length, 3);

  // Spotify playlist URL queues 3 tracks from the playlist.
  const plReply = await service.executeRich(
    { kind: "playlist", query: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M" },
    { platform: "feishu", userId: "ou_u1", userName: "小林" },
  );
  assert.equal(plReply.kind, "batch_queued");
  assert.equal(plReply.sourceTitle, "办公室午休");
  assert.equal(plReply.tracks.length, 3);

  // Vote-to-skip requires 2 distinct non-admin users.
  const vote1 = await service.executeRich(
    { kind: "skip" },
    { platform: "feishu", userId: "ou_u1", userName: "小林" },
  );
  assert.equal(vote1.kind, "skip_vote");
  assert.equal(vote1.currentVotes, 1);
  assert.equal(skips, 0);

  // Same user voting twice does not count as 2 votes.
  const vote1Dup = await service.executeRich(
    { kind: "skip" },
    { platform: "feishu", userId: "ou_u1", userName: "小林" },
  );
  assert.equal(vote1Dup.kind, "skip_vote");
  assert.equal(vote1Dup.currentVotes, 1);
  assert.equal(skips, 0);

  // Second distinct user completes the vote and skips.
  const vote2 = await service.executeRich(
    { kind: "skip" },
    { platform: "feishu", userId: "ou_u2", userName: "阿哲" },
  );
  assert.equal(vote2.kind, "skipped");
  assert.equal(skips, 1);
  assert.match(vote2.text, /投票通过/);

  // Admin skips immediately without waiting for votes.
  const adminSkip = await service.executeRich(
    { kind: "skip" },
    { platform: "feishu", userId: "ou_admin", userName: "管理员" },
  );
  assert.equal(adminSkip.kind, "skipped");
  assert.equal(skips, 2);
});

test("华语经典 samples multiple distinct queries and prefers distinct primary artists in a batch", async () => {
  const searchedQueries: string[] = [];
  const queued: SpotifyTrack[] = [];
  const spotify = {
    async searchTracks(query: string) {
      searchedQueries.push(query);
      const tag = searchedQueries.length;
      if (tag === 1) {
        return [
          searchTrack("jay-1", "晴天", "周杰伦", "叶惠美"),
          searchTrack("jay-2", "稻香", "周杰伦", "魔杰座"),
          searchTrack("jay-3", "七里香", "周杰伦", "七里香"),
          searchTrack("jay-4", "夜曲", "周杰伦", "十一月的萧邦"),
        ];
      }
      if (tag === 2) {
        return [
          searchTrack("eason-1", "十年", "陈奕迅", "黑白灰"),
          searchTrack("eason-2", "富士山下", "陈奕迅", "What's Going On"),
        ];
      }
      return [
        searchTrack("sun-1", "遇见", "孙燕姿", "The Moment"),
        searchTrack("jj-1", "江南", "林俊杰", "第二天堂"),
      ];
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
  } as unknown as SpotifyClient;

  const service = new JukeboxService(spotify, permissiveLedger(), config);
  const reply = await service.executeRich(
    { kind: "playlist", query: "华语经典" },
    { platform: "feishu", userId: "ou_u1", userName: "小林", conversationId: "feishu:oc_1" },
  );

  assert.equal(reply.kind, "batch_queued");
  assert.equal(reply.tracks.length, 3);
  assert.equal(searchedQueries.length, 3, "should sample 3 varied queries for 华语经典");
  assert.equal(new Set(searchedQueries).size, 3, "sampled queries should be distinct");

  const primaryArtists = reply.tracks.map((t) => t.artists[0]?.name);
  assert.equal(
    new Set(primaryArtists).size,
    3,
    `expected 3 distinct primary artists, got: ${primaryArtists.join(", ")}`,
  );
  assert.equal(queued.length, 3);
});

test("every mood playlist preset has a diverse multi-query pool and filters ultra-short/long tracks", async () => {
  const keys = Object.keys(MOOD_PLAYLIST_PRESETS);
  assert.equal(keys.length, 11);
  for (const [key, preset] of Object.entries(MOOD_PLAYLIST_PRESETS)) {
    assert.ok(preset.searchQueries.length >= 12, `${key} should have at least 12 varied queries`);
    assert.equal(
      new Set(preset.searchQueries).size,
      preset.searchQueries.length,
      `${key} searchQueries should be unique`,
    );
  }

  const queued: SpotifyTrack[] = [];
  let callIndex = 0;
  const spotify = {
    async searchTracks() {
      callIndex += 1;
      return [
        { ...searchTrack(`short-${callIndex}`, "Intro Skit", `ArtistS${callIndex}`, "Album"), duration_ms: 25_000 },
        { ...searchTrack(`long-${callIndex}`, "1 Hour Rain Noise", `ArtistL${callIndex}`, "Album"), duration_ms: 3_600_000 },
        { ...searchTrack(`good-${callIndex}`, `Real Song ${callIndex}`, `ArtistG${callIndex}`, "Album"), duration_ms: 210_000 },
      ];
    },
    async addToQueue(track: SpotifyTrack) {
      queued.push(track);
      return device;
    },
  } as unknown as SpotifyClient;

  const service = new JukeboxService(spotify, permissiveLedger(), config);
  const reply = await service.executeRich(
    { kind: "playlist", query: "轻音乐" },
    { platform: "feishu", userId: "ou_u1", userName: "小林", conversationId: "feishu:oc_1" },
  );
  assert.equal(reply.kind, "batch_queued");
  assert.equal(reply.tracks.length, 3);
  assert.ok(
    reply.tracks.every((t) => t.duration_ms >= 60_000 && t.duration_ms <= 10 * 60_000),
    "should filter out intro skits and 1-hour ambient tracks when normal tracks are available",
  );
  assert.equal(queued.length, 3);
});
