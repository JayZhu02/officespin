import assert from "node:assert/strict";
import test from "node:test";

import {
  toDeviceViews,
  toPlaybackView,
  toPlayerItemView,
  toQueueView,
} from "../src/player-view.js";
import type {
  SpotifyDevice,
  SpotifyEpisode,
  SpotifyTrack,
} from "../src/spotify-types.js";

function track(index = 1): SpotifyTrack {
  return {
    id: `track-${index}`,
    uri: `spotify:track:track-${index}`,
    name: `歌曲 ${index}`,
    duration_ms: 210_123,
    explicit: index % 2 === 0,
    artists: [
      { id: "artist-1", name: "歌手甲" },
      { id: "artist-2", name: "歌手乙" },
    ],
    album: {
      name: "测试专辑",
      images: [
        { url: "https://img.example/small.jpg", width: 64, height: 64 },
        { url: "https://img.example/large.jpg", width: 640, height: 640 },
        { url: "   ", width: 1_000, height: 1_000 },
      ],
    },
    external_urls: { spotify: `https://open.spotify.com/track/track-${index}` },
  };
}

function episode(index = 1): SpotifyEpisode {
  return {
    id: `episode-${index}`,
    uri: `spotify:episode:episode-${index}`,
    name: `播客单集 ${index}`,
    duration_ms: 1_800_000,
    explicit: false,
    show: { name: "科技播客" },
    external_urls: { spotify: `https://open.spotify.com/episode/episode-${index}` },
  };
}

const activeDevice: SpotifyDevice = {
  id: "device-active",
  name: "当前电脑",
  type: "Computer",
  is_active: true,
  is_private_session: false,
  is_restricted: false,
  volume_percent: 42,
};

test("maps a track without leaking the Spotify response shape", () => {
  assert.deepEqual(toPlayerItemView(track()), {
    id: "track-1",
    uri: "spotify:track:track-1",
    name: "歌曲 1",
    subtitle: "歌手甲、歌手乙",
    album: "测试专辑",
    imageUrl: "https://img.example/large.jpg",
    durationMs: 210_123,
    externalUrl: "https://open.spotify.com/track/track-1",
    explicit: false,
    type: "track",
  });
});

test("maps an episode into the same stable item shape", () => {
  assert.deepEqual(toPlayerItemView(episode()), {
    id: "episode-1",
    uri: "spotify:episode:episode-1",
    name: "播客单集 1",
    subtitle: "科技播客",
    album: null,
    imageUrl: null,
    durationMs: 1_800_000,
    externalUrl: "https://open.spotify.com/episode/episode-1",
    explicit: false,
    type: "episode",
  });
});

test("returns an explicit empty playback view", () => {
  assert.deepEqual(toPlaybackView(undefined), {
    isPlaying: false,
    progressMs: 0,
    item: null,
    device: null,
  });
});

test("maps playback state and marks its device as selected", () => {
  const result = toPlaybackView({
    is_playing: true,
    progress_ms: 12_345,
    item: episode(),
    device: activeDevice,
  });

  assert.equal(result.isPlaying, true);
  assert.equal(result.progressMs, 12_345);
  assert.equal(result.item?.type, "episode");
  assert.deepEqual(result.device, {
    id: "device-active",
    name: "当前电脑",
    type: "Computer",
    isActive: true,
    isRestricted: false,
    volumePercent: 42,
    isSelected: true,
  });
});

test("limits queue items to 30 and assigns one-based positions", () => {
  const queue = toQueueView({
    currently_playing: episode(),
    queue: Array.from({ length: 35 }, (_, index) => track(index + 1)),
  });

  assert.equal(queue.currentlyPlaying?.type, "episode");
  assert.equal(queue.totalItems, 35);
  assert.equal(queue.items.length, 30);
  assert.deepEqual(queue.items.map((item) => item.position), Array.from({ length: 30 }, (_, index) => index + 1));
  assert.equal(queue.items[0]?.id, "track-1");
  assert.equal(queue.items[29]?.id, "track-30");
  assert.equal(queue.estimatedAt, null);
  assert.equal(queue.totalEstimatedWaitMs, null);
});

test("adds conservative request attribution and cumulative wait estimates", () => {
  const queue = toQueueView(
    {
      currently_playing: episode(),
      queue: [track(1), track(2)],
    },
    {
      currentRemainingMs: 90_000,
      estimatedAt: "2026-07-21T06:00:00.000Z",
      attributions: [
        { requestedByName: "Alice", requestedAt: Date.UTC(2026, 6, 21, 6) },
        null,
      ],
    },
  );

  assert.equal(queue.items[0]?.requestedByName, "Alice");
  assert.equal(queue.items[0]?.requestedAt, "2026-07-21T06:00:00.000Z");
  assert.equal(queue.items[0]?.estimatedWaitMs, 90_000);
  assert.equal(queue.items[1]?.requestedByName, null);
  assert.equal(queue.items[1]?.requestedAt, null);
  assert.equal(queue.items[1]?.estimatedWaitMs, 300_123);
  assert.equal(queue.totalItems, 2);
  assert.equal(queue.estimatedAt, "2026-07-21T06:00:00.000Z");
  assert.equal(queue.totalEstimatedWaitMs, 510_246);
});

test("calculates the total estimate from the complete queue projection", () => {
  const queue = toQueueView(
    {
      currently_playing: episode(),
      queue: Array.from({ length: 35 }, (_, index) => track(index + 1)),
    },
    {
      currentRemainingMs: 1_000,
      estimatedAt: "2026-07-21T06:00:00.000Z",
    },
  );

  assert.equal(queue.totalItems, 35);
  assert.equal(queue.items.length, 30);
  assert.equal(queue.totalEstimatedWaitMs, 1_000 + (35 * 210_123));
});

test("maps devices and lets an explicit selection override the active device", () => {
  const selectedDevice: SpotifyDevice = {
    id: "device-selected",
    name: "会议室音箱",
    type: "Speaker",
    is_active: false,
    is_private_session: true,
    is_restricted: true,
    volume_percent: 105,
  };

  assert.deepEqual(toDeviceViews([activeDevice, selectedDevice], "device-selected"), [
    {
      id: "device-active",
      name: "当前电脑",
      type: "Computer",
      isActive: true,
      isRestricted: false,
      volumePercent: 42,
      isSelected: false,
    },
    {
      id: "device-selected",
      name: "会议室音箱",
      type: "Speaker",
      isActive: false,
      isRestricted: true,
      volumePercent: 100,
      isSelected: true,
    },
  ]);
});
