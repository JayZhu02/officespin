import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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
