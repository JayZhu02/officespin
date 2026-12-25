import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { UserVisibleError } from "../src/errors.js";
import { RequestLedger, type RequestLedgerLogEvent } from "../src/request-ledger.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

const policy = {
  duplicateWindowMinutes: 180,
};

function track(id: string): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name: `Track ${id}`,
    duration_ms: 180_000,
    explicit: false,
    artists: [{ id: "artist", name: "Artist" }],
  };
}

test("persists consecutive requests from one user without quota metadata", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();

  const ledger = new RequestLedger(directory, policy);
  for (let index = 1; index <= 5; index += 1) {
    await ledger.record(
      "user-1",
      "Alice",
      track(`track${String(index).padStart(18, "0")}`),
      now - (6 - index) * 1_000,
    );
  }

  const reloaded = new RequestLedger(directory, policy);
  await reloaded.initialize();
  assert.equal(reloaded.getUserSummary("user-1", now).recentRequests.length, 3);
});

test("rejects a duplicate track inside the duplicate window", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const duplicate = track("track000000000000000003");

  const ledger = new RequestLedger(directory, policy);
  await ledger.record("user-1", "Alice", duplicate, now);

  assert.throws(
    () => ledger.assertTrackNotDuplicate(duplicate, now + 179 * 60_000),
    (error: unknown) => error instanceof UserVisibleError && error.code === "DUPLICATE_TRACK",
  );
  assert.doesNotThrow(() => ledger.assertTrackNotDuplicate(duplicate, now + 180 * 60_000));
});

test("returns the three most recent requests without changing the v1 file", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const ledger = new RequestLedger(directory, policy);

  await ledger.record("user-1", "Alice", track("track000000000000000011"), now - 70 * 60_000);
  await ledger.record("user-1", "Alice", track("track000000000000000012"), now - 30 * 60_000);
  await ledger.record("user-2", "Bob", track("track000000000000000013"), now - 20 * 60_000);
  await ledger.record("user-1", "Alice", track("track000000000000000014"), now - 10 * 60_000);

  assert.deepEqual(ledger.getUserSummary("user-1", now), {
    recentRequests: [
      {
        trackUri: "spotify:track:track000000000000000014",
        trackName: "Track track000000000000000014",
        artists: "Artist",
        requestedAt: now - 10 * 60_000,
      },
      {
        trackUri: "spotify:track:track000000000000000012",
        trackName: "Track track000000000000000012",
        artists: "Artist",
        requestedAt: now - 30 * 60_000,
      },
      {
        trackUri: "spotify:track:track000000000000000011",
        trackName: "Track track000000000000000011",
        artists: "Artist",
        requestedAt: now - 70 * 60_000,
      },
    ],
  });

  const persisted = JSON.parse(
    await readFile(path.join(directory, "request-ledger.json"), "utf8"),
  ) as Record<string, unknown>;
  assert.deepEqual(Object.keys(persisted).sort(), ["requests", "version"]);
  assert.equal(persisted.version, 1);
});

test("attributes queue entries only when both URI mappings are unique", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const ledger = new RequestLedger(directory, policy);
  const unique = track("track000000000000000021");
  const ambiguous = track("track000000000000000022");

  await ledger.record("user-1", "Alice", unique, now - 3_000);
  await ledger.record("user-1", "Alice", ambiguous, now - 2_000);
  await ledger.record("user-2", "Bob", ambiguous, now - 1_000);

  const matches = ledger.matchQueueRequests(
    [unique, ambiguous, track("track000000000000000023")],
    now,
  );
  assert.deepEqual(matches, [
    { requestedByName: "Alice", requestedAt: now - 3_000 },
    null,
    null,
  ]);
  assert.equal("userId" in (matches[0] ?? {}), false);

  assert.deepEqual(ledger.matchQueueRequests([unique, unique], now), [null, null]);
});

test("never exposes a legacy record whose display name is the raw user ID", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const sensitiveUserId = "staff-sensitive-123";
  const legacyTrack = track("track000000000000000031");
  await writeFile(
    path.join(directory, "request-ledger.json"),
    `${JSON.stringify({
      version: 1,
      requests: [{
        userId: sensitiveUserId,
        userName: sensitiveUserId,
        trackUri: legacyTrack.uri,
        trackName: legacyTrack.name,
        artists: "Artist",
        requestedAt: now - 1_000,
      }],
    })}\n`,
    "utf8",
  );

  const ledger = new RequestLedger(directory, policy);
  await ledger.initialize();
  assert.deepEqual(ledger.matchQueueRequests([legacyTrack], now), [null]);
  assert.throws(
    () => ledger.assertTrackNotDuplicate(legacyTrack, now),
    (error: unknown) => {
      assert.ok(error instanceof UserVisibleError);
      assert.equal(error.code, "DUPLICATE_TRACK");
      assert.doesNotMatch(error.message, new RegExp(sensitiveUserId));
      return true;
    },
  );
});

test("persists an empty display name instead of a raw user ID", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const ledger = new RequestLedger(directory, policy);
  const sensitiveUserId = "staff-sensitive-456";

  assert.deepEqual(
    await ledger.record(
      sensitiveUserId,
      sensitiveUserId,
      track("track000000000000000032"),
    ),
    { persisted: true },
  );

  const persisted = JSON.parse(
    await readFile(path.join(directory, "request-ledger.json"), "utf8"),
  ) as { requests: Array<{ userName: string }> };
  assert.equal(persisted.requests[0]?.userName, "");
});

test("matches all retained requests for a user independently of the recent-three summary", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const ledger = new RequestLedger(directory, policy);
  const tracks = [
    track("track000000000000000041"),
    track("track000000000000000042"),
    track("track000000000000000043"),
    track("track000000000000000044"),
  ];
  for (const [index, requestedTrack] of tracks.entries()) {
    await ledger.record("user-1", "Alice", requestedTrack, now - (4 - index) * 1_000);
  }

  assert.equal(ledger.getUserSummary("user-1", now).recentRequests.length, 3);
  assert.deepEqual(
    ledger.findUserQueueRequests("user-1", tracks, now).map(({ position }) => position),
    [1, 2, 3, 4],
  );
});

test("keeps queue attribution for at least 60 minutes while retaining history for 24 hours", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const recentTrack = track("track000000000000000045");
  const oldQueueTrack = track("track000000000000000046");
  const historyTrack = track("track000000000000000047");
  const expiredHistoryTrack = track("track000000000000000048");
  const ledger = new RequestLedger(directory, {
    duplicateWindowMinutes: 30,
  });

  await ledger.record("user-1", "Alice", expiredHistoryTrack, now - 25 * 60 * 60_000);
  await ledger.record("user-1", "Alice", historyTrack, now - 23 * 60 * 60_000);
  await ledger.record("user-1", "Alice", oldQueueTrack, now - 61 * 60_000);
  await ledger.record("user-1", "Alice", recentTrack, now - 59 * 60_000);

  assert.deepEqual(
    ledger.matchQueueRequests([recentTrack, oldQueueTrack, historyTrack], now),
    [{ requestedByName: "Alice", requestedAt: now - 59 * 60_000 }, null, null],
  );
  assert.deepEqual(
    ledger.findUserQueueRequests("user-1", [recentTrack, oldQueueTrack, historyTrack], now),
    [{ position: 1, trackUri: recentTrack.uri, requestedAt: now - 59 * 60_000 }],
  );
  assert.deepEqual(
    ledger.getUserSummary("user-1", now).recentRequests.map(({ trackUri }) => trackUri),
    [recentTrack.uri, oldQueueTrack.uri, historyTrack.uri],
  );
});

test("extends queue attribution to the duplicate window when it exceeds 60 minutes", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const retainedTrack = track("track000000000000000049");
  const expiredTrack = track("track000000000000000050");
  const ledger = new RequestLedger(directory, { duplicateWindowMinutes: 120 });

  await ledger.record("user-1", "Alice", expiredTrack, now - 121 * 60_000);
  await ledger.record("user-1", "Alice", retainedTrack, now - 119 * 60_000);

  assert.deepEqual(ledger.matchQueueRequests([retainedTrack, expiredTrack], now), [
    { requestedByName: "Alice", requestedAt: now - 119 * 60_000 },
    null,
  ]);
});

test("keeps an in-memory record and emits a structured event when persistence fails", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const blockingFile = path.join(directory, "not-a-directory");
  await writeFile(blockingFile, "blocked", "utf8");
  const events: RequestLedgerLogEvent[] = [];
  const ledger = new RequestLedger(blockingFile, policy, {
    logger: {
      error: (event) => events.push(event),
      info: (event) => events.push(event),
    },
  });
  const now = Date.now();
  const requestedTrack = track("track000000000000000051");

  const result = await ledger.record("private-user-id", "Alice", requestedTrack, now);

  assert.deepEqual(result, { persisted: false });
  assert.equal(ledger.getUserSummary("private-user-id", now).recentRequests.length, 1);
  assert.deepEqual(ledger.getStorageHealth(), {
    status: "degraded",
    lastSuccessfulAt: null,
    lastFailureAt: new Date(now).toISOString(),
    consecutiveFailures: 1,
  });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    timestamp: new Date(now).toISOString(),
    eventCode: "LEDGER_PERSIST_FAILURE",
    errorCode: "EEXIST",
  });
  assert.doesNotMatch(JSON.stringify(events), /private-user-id|Alice/);

  await ledger.record(
    "private-user-id",
    "Alice",
    track("track000000000000000052"),
    now + 1_000,
  );
  assert.equal(events.length, 1);
  await ledger.record(
    "private-user-id",
    "Alice",
    track("track000000000000000053"),
    now + 60_001,
  );
  assert.deepEqual(events[1], {
    timestamp: new Date(now + 60_001).toISOString(),
    eventCode: "LEDGER_PERSIST_FAILURE_SUMMARY",
    failuresSinceLastReport: 2,
    totalFailures: 3,
    outageDurationMs: 60_001,
  });

  await rm(blockingFile, { force: true });
  assert.deepEqual(
    await ledger.record("private-user-id", "Alice", track("track000000000000000054"), now + 60_002),
    { persisted: true },
  );
  assert.deepEqual(ledger.getStorageHealth(), {
    status: "ok",
    lastSuccessfulAt: new Date(now + 60_002).toISOString(),
    lastFailureAt: new Date(now + 60_001).toISOString(),
    consecutiveFailures: 0,
  });
  assert.deepEqual(events[2], {
    timestamp: new Date(now + 60_002).toISOString(),
    eventCode: "LEDGER_PERSIST_RECOVERED",
    totalFailures: 3,
    outageDurationMs: 60_002,
  });
  assert.doesNotMatch(JSON.stringify(events), /private-user-id|Alice/);
});

test("matches the most recent requester attribution for a currently playing track", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const played = track("track000000000000000060");
  const ledger = new RequestLedger(directory, { duplicateWindowMinutes: 30 });

  await ledger.record("user-1", "Alice", played, now - 40 * 60_000);
  await ledger.record("user-2", "Bob", played, now - 10 * 60_000);

  assert.deepEqual(ledger.matchTrackRequest(played, now), {
    requestedByName: "Bob",
    requestedAt: now - 10 * 60_000,
  });
  assert.equal(ledger.matchTrackRequest(played, now + 60 * 60_000), null);
  assert.equal(ledger.matchTrackRequest(null, now), null);
});

test("returns recent history newest-first across all users without exposing raw userId", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const older = track("track000000000000000061");
  const newer = track("track000000000000000062");
  const expired = track("track000000000000000063");
  const ledger = new RequestLedger(directory, { duplicateWindowMinutes: 30 });

  await ledger.record("ou_old", "Alice", expired, now - 25 * 60 * 60_000);
  await ledger.record("ou_user1", "Alice", older, now - 15 * 60_000);
  await ledger.record("ou_user2", "Bob", newer, now - 5 * 60_000);

  const history = ledger.getRecentHistory(10, now);
  assert.deepEqual(history, [
    {
      trackUri: newer.uri,
      trackName: newer.name,
      artists: "Artist",
      requestedByName: "Bob",
      requestedAt: now - 5 * 60_000,
    },
    {
      trackUri: older.uri,
      trackName: older.name,
      artists: "Artist",
      requestedByName: "Alice",
      requestedAt: now - 15 * 60_000,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(history), /ou_user1|ou_user2|ou_old/);
});

test("aggregates leaderboard top tracks and top requesters without exposing userId", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const hit = track("track000000000000000071");
  const other = track("track000000000000000072");
  const ledger = new RequestLedger(directory, { duplicateWindowMinutes: 30 });

  await ledger.record("ou_a", "小林", hit, now - 30 * 60_000);
  await ledger.record("ou_b", "阿哲", hit, now - 20 * 60_000);
  await ledger.record("ou_a", "小林", other, now - 10 * 60_000);

  const board = ledger.getLeaderboard(5, now);
  assert.equal(board.totalRequests, 3);
  assert.equal(board.topTracks[0]!.trackUri, hit.uri);
  assert.equal(board.topTracks[0]!.count, 2);
  assert.deepEqual(board.topRequesters, [
    { requestedByName: "小林", count: 2 },
    { requestedByName: "阿哲", count: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(board), /ou_a|ou_b/);
});

test("aggregates today's daily summary and deduplicated active conversation IDs", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const todayEvening = new Date(2026, 11, 22, 19, 0, 0).getTime();
  const yesterdayEvening = new Date(2026, 11, 21, 21, 0, 0).getTime();
  const songA = track("track000000000000000081");
  const songB = track("track000000000000000082");
  const ledger = new RequestLedger(directory, { duplicateWindowMinutes: 30 });

  await ledger.record("ou_old", "昨日", songB, yesterdayEvening, "feishu:oc_old");
  await ledger.record("ou_a", "小林", songA, todayEvening - 3 * 60 * 60_000, "feishu:oc_office");
  await ledger.record("ou_b", "阿哲", songA, todayEvening - 2 * 60 * 60_000, "feishu:oc_office");
  await ledger.record("ou_b", "阿哲", songB, todayEvening - 1 * 60 * 60_000, "wecom:wr_team");

  const summary = ledger.getDailySummary(3, todayEvening);
  assert.equal(summary.totalRequests, 3);
  assert.equal(summary.topTracks[0]?.trackUri, songA.uri);
  assert.equal(summary.topTracks[0]?.count, 2);
  assert.deepEqual(summary.conversationIds, ["feishu:oc_office", "wecom:wr_team"]);
});

test("persists leaderboard continuously across days, supports period filters, rolls >365d events into archive, and seeds legacy ledger files", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-persistent-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const now = new Date(2026, 11, 25, 14, 0, 0).getTime();
  const dayMs = 24 * 60 * 60_000;
  const ancientTrack = track("track000000000000000091");
  const monthTrack = track("track000000000000000092");
  const weekTrack = track("track000000000000000093");
  const todayTrack = track("track000000000000000094");

  // Seed a legacy request-ledger.json (without leaderboard-history.json) containing >24h old records.
  await writeFile(
    path.join(directory, "request-ledger.json"),
    `${JSON.stringify({
      version: 1,
      requests: [
        {
          userId: "ou_legacy_1",
          userName: "小林",
          trackUri: ancientTrack.uri,
          trackName: ancientTrack.name,
          artists: "Artist",
          requestedAt: now - 400 * dayMs,
        },
        {
          userId: "ou_legacy_2",
          userName: "阿哲",
          trackUri: monthTrack.uri,
          trackName: monthTrack.name,
          artists: "Artist",
          requestedAt: now - 15 * dayMs,
        },
      ],
    })}\n`,
    "utf8",
  );

  const ledger = new RequestLedger(directory, { duplicateWindowMinutes: 30 });
  await ledger.initialize();

  // Record a 3-day-ago request and a today request.
  await ledger.record("ou_u1", "小林", weekTrack, now - 3 * dayMs);
  await ledger.record("ou_u1", "小林", todayTrack, now - 30 * 60_000);
  await ledger.record("ou_u2", "阿哲", todayTrack, now - 10 * 60_000);

  // Reload from disk to verify persistence across restarts.
  const reloaded = new RequestLedger(directory, { duplicateWindowMinutes: 30 });
  await reloaded.initialize();

  const allBoard = reloaded.getLeaderboard(10, now, "all");
  assert.equal(allBoard.period, "all");
  assert.equal(allBoard.totalRequests, 5);
  assert.equal(allBoard.sinceAt, now - 400 * dayMs);
  assert.equal(allBoard.topTracks[0]?.trackUri, todayTrack.uri);
  assert.equal(allBoard.topTracks[0]?.count, 2);
  assert.deepEqual(allBoard.topRequesters, [
    { requestedByName: "小林", count: 3 },
    { requestedByName: "阿哲", count: 2 },
  ]);
  assert.ok(allBoard.topTracks.some((entry) => entry.trackUri === ancientTrack.uri));

  const monthBoard = reloaded.getLeaderboard(10, now, "30d");
  assert.equal(monthBoard.period, "30d");
  assert.equal(monthBoard.totalRequests, 4);

  const weekBoard = reloaded.getLeaderboard(10, now, "7d");
  assert.equal(weekBoard.period, "7d");
  assert.equal(weekBoard.totalRequests, 3);

  const todayBoard = reloaded.getLeaderboard(10, now, "today");
  assert.equal(todayBoard.period, "today");
  assert.equal(todayBoard.totalRequests, 2);
  assert.equal(todayBoard.topTracks[0]?.trackUri, todayTrack.uri);

  // Ensure leaderboard-history.json never leaks raw platform userIds.
  const historyJson = await readFile(path.join(directory, "leaderboard-history.json"), "utf8");
  assert.doesNotMatch(historyJson, /ou_legacy_1|ou_legacy_2|ou_u1|ou_u2/);
});
