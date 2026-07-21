import assert from "node:assert/strict";
import test from "node:test";

import type { AppConfig } from "../src/config.js";
import { UserVisibleError } from "../src/errors.js";
import { JukeboxService, formatDuration } from "../src/jukebox-service.js";
import type { RequestLedger } from "../src/request-ledger.js";
import type { SpotifyClient } from "../src/spotify-client.js";
import type { SpotifyDevice, SpotifyTrack } from "../src/spotify-types.js";

const config: AppConfig = {
  dingtalk: {
    clientId: "test",
    clientSecret: "test",
    adminUserIds: new Set<string>(),
  },
  spotify: {
    clientId: "test",
    clientSecret: "test",
    redirectUri: "http://127.0.0.1:3000/auth/spotify/callback",
  },
  server: { host: "127.0.0.1", port: 3000 },
  policy: {
    allowExplicit: false,
    maxRequestsPerUser: 3,
    requestWindowMinutes: 60,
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
    assertUserCanRequest() {},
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

test("uses the last matching queue item when the requested track is repeated", async () => {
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

  assert.match(reply, /预计第 3 首轮到，约 5 分钟后播放/);
});

test("estimates from queued tracks when playback state is unavailable", async () => {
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

  assert.match(reply, /预计第 2 首轮到，约 1 分钟后播放/);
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
    assertUserCanRequest() {},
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

test("shows numbered search results and queues the selected track", async () => {
  const first = searchTrack("track-1", "晴天", "周杰伦", "叶惠美");
  const second = searchTrack("track-2", "晴天（现场版）", "五月天", "现场人生");
  const queued: SpotifyTrack[] = [];
  const searchCalls: Array<[string, boolean, number]> = [];
  let userLimitChecks = 0;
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
    assertUserCanRequest() {
      userLimitChecks += 1;
    },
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
  assert.equal(userLimitChecks, 1);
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

test("reports quota, recent songs, and a conservatively matched queue ETA", async () => {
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
        used: 2,
        remaining: 1,
        resetAt: Date.now() + 20 * 60_000,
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

  assert.match(reply, /已用 2\/3 首，剩余 1 首/);
  assert.match(reply, /Requested — Artist/);
  assert.match(reply, /第 2 首 · Requested — Artist · 约 5 分钟后/);
  assert.doesNotMatch(reply, /user-1/);
});
