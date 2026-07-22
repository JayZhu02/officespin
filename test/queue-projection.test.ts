import assert from "node:assert/strict";
import test from "node:test";

import {
  findUniqueQueueItem,
  playbackRemainingMs,
  projectQueueItems,
} from "../src/queue-projection.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

function track(id: string, durationMs: number): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name: id,
    duration_ms: durationMs,
    explicit: false,
    artists: [],
  };
}

test("projects cumulative waits and the complete queue total", () => {
  const items = [track("one", 60_000), track("two", 90_000), track("three", 120_000)];
  const projection = projectQueueItems(items, 30_000);

  assert.deepEqual(projection.items.map((item) => item.estimatedWaitMs), [30_000, 90_000, 180_000]);
  assert.deepEqual(projection.items.map((item) => item.position), [1, 2, 3]);
  assert.equal(projection.totalEstimatedWaitMs, 300_000);
});

test("propagates an unknown playback base instead of inventing ETAs", () => {
  const projection = projectQueueItems([track("one", 60_000)], null);
  assert.equal(projection.items[0]?.estimatedWaitMs, null);
  assert.equal(projection.totalEstimatedWaitMs, null);
  assert.equal(playbackRemainingMs(undefined), null);
});

test("returns a target only when its queue identity is unique", () => {
  const requested = track("requested", 60_000);
  const unique = projectQueueItems([track("ahead", 30_000), requested], 0);
  const duplicate = projectQueueItems([requested, { ...requested }], 0);

  assert.equal(
    findUniqueQueueItem(unique, (item) => item.uri === requested.uri)?.position,
    2,
  );
  assert.equal(findUniqueQueueItem(duplicate, (item) => item.uri === requested.uri), null);
});
