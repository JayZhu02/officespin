import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { UserVisibleError } from "../src/errors.js";
import { RequestLedger } from "../src/request-ledger.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

const policy = {
  allowExplicit: false,
  maxRequestsPerUser: 2,
  requestWindowMinutes: 60,
  duplicateWindowMinutes: 180,
  searchResultMinutes: 10,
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

test("enforces the per-user request window and persists it", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();

  const ledger = new RequestLedger(directory, policy);
  await ledger.record("user-1", "Alice", track("track000000000000000001"), now - 20_000);
  await ledger.record("user-1", "Alice", track("track000000000000000002"), now - 10_000);

  const reloaded = new RequestLedger(directory, policy);
  await reloaded.initialize();
  assert.throws(
    () => reloaded.assertUserCanRequest("user-1", now),
    (error: unknown) => error instanceof UserVisibleError && error.code === "USER_REQUEST_LIMIT",
  );
  assert.doesNotThrow(() => reloaded.assertUserCanRequest("user-2", now));
  assert.doesNotThrow(() => reloaded.assertUserCanRequest("user-1", now + 60 * 60_000));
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

test("returns quota and the three most recent requests without changing the v1 file", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-ledger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  const ledger = new RequestLedger(directory, policy);

  await ledger.record("user-1", "Alice", track("track000000000000000011"), now - 70 * 60_000);
  await ledger.record("user-1", "Alice", track("track000000000000000012"), now - 30 * 60_000);
  await ledger.record("user-2", "Bob", track("track000000000000000013"), now - 20 * 60_000);
  await ledger.record("user-1", "Alice", track("track000000000000000014"), now - 10 * 60_000);

  assert.deepEqual(ledger.getUserSummary("user-1", now), {
    used: 2,
    remaining: 0,
    resetAt: now + 30 * 60_000,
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
