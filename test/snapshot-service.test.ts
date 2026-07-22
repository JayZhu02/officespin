import assert from "node:assert/strict";
import test from "node:test";

import {
  JukeboxSnapshotService,
  type SnapshotSpotifyPort,
} from "../src/snapshot-service.js";
import type {
  SpotifyDevice,
  SpotifyPlaybackState,
  SpotifyQueue,
  SpotifyTrack,
} from "../src/spotify-types.js";

const NOW = Date.UTC(2026, 6, 22, 3);
const TRACK: SpotifyTrack = {
  id: "track-id",
  uri: "spotify:track:track-id",
  name: "Track",
  duration_ms: 180_000,
  explicit: false,
  artists: [{ id: "artist-id", name: "Artist" }],
};
const PLAYBACK: SpotifyPlaybackState = {
  is_playing: true,
  progress_ms: 30_000,
  item: TRACK,
};
const QUEUE: SpotifyQueue = { currently_playing: TRACK, queue: [TRACK] };
const DEVICE: SpotifyDevice = {
  id: "device-id",
  name: "Device",
  type: "Computer",
  is_active: true,
  is_private_session: false,
  is_restricted: false,
  volume_percent: 40,
};

class FakeSpotify implements SnapshotSpotifyPort {
  authorized = true;
  fail?: "playback" | "queue" | "devices";
  reads = 0;

  isAuthorized(): boolean { return this.authorized; }
  async getPlaybackState(): Promise<SpotifyPlaybackState | undefined> {
    this.reads += 1;
    if (this.fail === "playback") throw new Error("playback unavailable");
    return PLAYBACK;
  }
  async getQueue(): Promise<SpotifyQueue> {
    this.reads += 1;
    if (this.fail === "queue") throw new Error("queue unavailable");
    return QUEUE;
  }
  async getDevices(): Promise<SpotifyDevice[]> {
    this.reads += 1;
    if (this.fail === "devices") throw new Error("devices unavailable");
    return [DEVICE];
  }
  getSelectedDeviceId(): string | undefined { return undefined; }
  getSyncState() {
    const timestamp = new Date(NOW).toISOString();
    return {
      status: "fresh" as const,
      lastSuccessfulAt: timestamp,
      resourceLastSuccessfulAt: { playback: timestamp, queue: timestamp, devices: timestamp },
      nextCheckAt: null,
      nextRetryAt: null,
      consecutiveFailures: 0,
      staleResources: [],
    };
  }
}

test("returns a fixed-clock partial snapshot for every failed resource", async () => {
  for (const failed of ["playback", "queue", "devices"] as const) {
    const spotify = new FakeSpotify();
    spotify.fail = failed;
    const service = new JukeboxSnapshotService(spotify, { now: () => NOW });
    const snapshot = await service.getSnapshot();

    assert.equal(snapshot.generatedAt, new Date(NOW).toISOString());
    assert.equal(snapshot.authorized, true);
    assert.equal(snapshot.sync.status, "stale");
    assert.equal(snapshot.sync.staleResources.includes(failed), true);
    if (failed === "playback") assert.equal(snapshot.playback, null);
    if (failed === "queue") assert.equal(snapshot.queue.totalItems, 0);
    if (failed === "devices") assert.deepEqual(snapshot.devices, []);
  }
});

test("does not read Spotify resources when authorization is absent", async () => {
  const spotify = new FakeSpotify();
  spotify.authorized = false;
  const service = new JukeboxSnapshotService(spotify, { now: () => NOW });
  const snapshot = await service.getSnapshot();

  assert.equal(snapshot.authorized, false);
  assert.equal(snapshot.queue.totalItems, 0);
  assert.equal(spotify.reads, 0);
});

test("projects conservative attribution and degrades a failing bot provider", async () => {
  const spotify = new FakeSpotify();
  const service = new JukeboxSnapshotService(spotify, {
    now: () => NOW,
    requestHistory: {
      matchQueueRequests: () => [{ requestedByName: "Alice", requestedAt: NOW - 1_000 }],
    },
    getDingTalkState: () => { throw new Error("state unavailable"); },
  });
  const snapshot = await service.getSnapshot();

  assert.equal(snapshot.queue.items[0]?.requestedByName, "Alice");
  assert.equal(snapshot.queue.totalItems, 1);
  assert.equal(snapshot.bot?.status, "disconnected");
});
