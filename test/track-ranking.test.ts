import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeTrackText,
  rankTracks,
  shouldAutoSelectTrack,
} from "../src/track-ranking.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

function track(id: string, name: string, artist: string, album: string): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: 180_000,
    explicit: false,
    artists: [{ id: `artist-${id}`, name: artist }],
    album: { name: album },
  };
}

test("normalizes compatibility characters, case, punctuation, and whitespace", () => {
  assert.equal(normalizeTrackText("  Ｈｅｌｌｏ，  WORLD！ "), "hello world");
});

test("ranks studio versions above unrequested live and remix variants", () => {
  const live = track("live", "晴天", "周杰伦", "晴天 Live");
  const remix = track("remix", "晴天 Remix", "周杰伦", "Remixes");
  const studio = track("studio", "晴天", "周杰伦", "叶惠美");

  assert.deepEqual(rankTracks("晴天", [live, remix, studio]).map(({ id }) => id), [
    "studio",
    "live",
    "remix",
  ]);
  assert.equal(rankTracks("晴天 remix", [studio, remix])[0]?.id, "remix");
});

test("auto-selects only a unique exact title or a unique full title-and-artist match", () => {
  const primary = track("primary", "晴天", "周杰伦", "叶惠美");
  const other = track("other", "晴天（现场版）", "五月天", "现场人生");
  const duplicate = track("duplicate", "晴天", "周杰伦", "精选集");

  assert.equal(shouldAutoSelectTrack("晴天 周杰伦", [primary, other]), true);
  assert.equal(shouldAutoSelectTrack("晴天 周杰伦", [primary, duplicate, other]), false);
  assert.equal(shouldAutoSelectTrack("晴天", [primary, other]), true);
  assert.equal(shouldAutoSelectTrack("晴天", [primary, duplicate, other]), false);
});
