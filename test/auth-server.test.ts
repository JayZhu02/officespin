import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { AuthServer } from "../src/auth-server.js";
import type { AppConfig } from "../src/config.js";
import type {
  SpotifyDevice,
  SpotifyPlaybackState,
  SpotifyQueue,
} from "../src/spotify-types.js";

const desktop: SpotifyDevice = {
  id: "desktop-id",
  is_active: false,
  is_private_session: false,
  is_restricted: false,
  name: "Office Desktop",
  type: "Computer",
  volume_percent: 58,
};

const phone: SpotifyDevice = {
  id: "phone-id",
  is_active: true,
  is_private_session: false,
  is_restricted: false,
  name: "Office Phone",
  type: "Smartphone",
  volume_percent: 75,
};

class FakeSpotify {
  readonly actions: string[] = [];
  selectedDeviceId?: string;

  isAuthorized(): boolean {
    return true;
  }

  createAuthorizationUrl(state: string): string {
    return `https://accounts.spotify.test/authorize?state=${encodeURIComponent(state)}`;
  }

  async exchangeAuthorizationCode(): Promise<void> {}

  async getPlaybackState(): Promise<SpotifyPlaybackState> {
    return {
      is_playing: true,
      progress_ms: 30_000,
      item: null,
      device: phone,
    };
  }

  async getQueue(): Promise<SpotifyQueue> {
    return { currently_playing: null, queue: [] };
  }

  async getDevices(): Promise<SpotifyDevice[]> {
    return [desktop, phone];
  }

  getSelectedDeviceId(): string | undefined {
    return this.selectedDeviceId;
  }

  getSyncState() {
    return {
      status: "fresh" as const,
      lastSuccessfulAt: "2026-07-21T06:00:00.000Z",
      nextRetryAt: null,
      consecutiveFailures: 0,
      staleResources: [],
    };
  }

  async resume(): Promise<void> {
    this.actions.push("play");
  }

  async pause(): Promise<void> {
    this.actions.push("pause");
  }

  async skipToNext(): Promise<void> {
    this.actions.push("next");
  }

  async skipToPrevious(): Promise<void> {
    this.actions.push("previous");
  }

  async setVolume(volumePercent: number): Promise<void> {
    this.actions.push(`volume:${volumePercent}`);
  }

  async selectDevice(deviceId: string, play: boolean): Promise<SpotifyDevice> {
    this.selectedDeviceId = deviceId;
    this.actions.push(`device:${deviceId}:${play}`);
    return deviceId === desktop.id ? desktop : phone;
  }
}

async function withServer(
  run: (baseUrl: string, spotify: FakeSpotify) => Promise<void>,
  getDingTalkState?: () => {
    connected: boolean;
    reconnecting: boolean;
    queuedMessages: number;
    status: "stopped" | "connecting" | "connected" | "reconnecting" | "disconnected";
  },
): Promise<void> {
  const webRoot = await mkdtemp(path.join(os.tmpdir(), "jukebox-web-"));
  await mkdir(path.join(webRoot, "assets"));
  await writeFile(path.join(webRoot, "index.html"), "<!doctype html><main>console</main>", "utf8");
  await writeFile(path.join(webRoot, "assets", "app-12345678.js"), "console.log('ok')", "utf8");

  const spotify = new FakeSpotify();
  const server = new AuthServer(config(), spotify, {
    host: "127.0.0.1",
    port: 0,
    webRoot,
    getDingTalkState,
  });

  try {
    await server.start();
    const address = server.getAddress();
    assert.ok(address);
    await run(address.url, spotify);
  } finally {
    await server.stop();
    await rm(webRoot, { recursive: true, force: true });
  }
}

test("serves the production console with a CSP that permits dynamic control styles", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /console/);
    assert.match(response.headers.get("content-security-policy") ?? "", /style-src-attr 'unsafe-inline'/);
  });
});

test("reports the configured Spotify device as the effective selected device", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      selectedDeviceId: string | null;
      items: Array<{ id: string | null; isSelected: boolean }>;
    };
    assert.equal(body.selectedDeviceId, desktop.id);
    assert.equal(body.items.find((device) => device.id === desktop.id)?.isSelected, true);
    assert.equal(body.items.find((device) => device.id === phone.id)?.isSelected, false);
  });
});

test("returns one player, queue, device, and sync snapshot", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/snapshot`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      authorized: boolean;
      playback: { isPlaying: boolean } | null;
      queue: { items: unknown[] };
      devices: Array<{ id: string | null; isSelected: boolean }>;
      selectedDeviceId: string | null;
      sync: { status: string; lastSuccessfulAt: string | null };
    };

    assert.equal(body.authorized, true);
    assert.equal(body.playback?.isPlaying, true);
    assert.deepEqual(body.queue.items, []);
    assert.equal(body.selectedDeviceId, desktop.id);
    assert.equal(body.devices.find((device) => device.id === desktop.id)?.isSelected, true);
    assert.deepEqual(body.sync, {
      status: "fresh",
      lastSuccessfulAt: "2026-07-21T06:00:00.000Z",
      nextRetryAt: null,
      consecutiveFailures: 0,
      staleResources: [],
    });
  });
});

test("keeps health HTTP 200 while reporting component detail", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      ok: boolean;
      status: string;
      spotify: { authorized: boolean; status: string };
      dingtalk: unknown;
    };
    assert.equal(body.ok, true);
    assert.equal(body.status, "ok");
    assert.deepEqual(body.spotify, {
      authorized: true,
      status: "fresh",
      lastSuccessfulAt: "2026-07-21T06:00:00.000Z",
      nextRetryAt: null,
      consecutiveFailures: 0,
    });
    assert.equal(body.dingtalk, null);
  });
});

test("reports degraded health without changing liveness status when DingTalk is reconnecting", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      ok: boolean;
      status: string;
      dingtalk: {
        connected: boolean;
        reconnecting: boolean;
        queuedMessages: number;
        status: string;
      };
    };
    assert.equal(body.ok, true);
    assert.equal(body.status, "degraded");
    assert.deepEqual(body.dingtalk, {
      connected: false,
      reconnecting: true,
      queuedMessages: 4,
      status: "reconnecting",
    });
  }, () => ({
    connected: false,
    reconnecting: true,
    queuedMessages: 4,
    status: "reconnecting",
  }));
});

test("accepts same-origin player actions and requires an Origin header", async () => {
  await withServer(async (baseUrl, spotify) => {
    const accepted = await fetch(`${baseUrl}/api/player/actions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: baseUrl,
      },
      body: JSON.stringify({ action: "next" }),
    });
    assert.equal(accepted.status, 204);
    assert.deepEqual(spotify.actions, ["next"]);

    const missingOrigin = await fetch(`${baseUrl}/api/player/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "pause" }),
    });
    assert.equal(missingOrigin.status, 403);
    assert.deepEqual(spotify.actions, ["next"]);
  });
});

test("rejects DNS-rebinding hostnames and preserves non-API method errors", async () => {
  await withServer(async (baseUrl) => {
    const rebound = await fetch(`${baseUrl}/api/player/actions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Host: "evil.example",
        Origin: "http://evil.example",
      },
      body: JSON.stringify({ action: "next" }),
    });
    assert.equal(rebound.status, 403);

    const wrongMethod = await fetch(`${baseUrl}/health`, { method: "POST" });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "GET");
  });
});

function config(): AppConfig {
  return {
    dingtalk: {
      clientId: "test",
      clientSecret: "test",
      adminUserIds: new Set<string>(),
    },
    spotify: {
      clientId: "test",
      clientSecret: "test",
      redirectUri: "http://127.0.0.1:3000/auth/spotify/callback",
      deviceName: desktop.name,
    },
    server: {
      host: "127.0.0.1",
      port: 3000,
    },
    policy: {
      allowExplicit: false,
      maxRequestsPerUser: 3,
      requestWindowMinutes: 60,
      duplicateWindowMinutes: 180,
      searchResultMinutes: 10,
    },
    dataDir: path.join(os.tmpdir(), "jukebox-test-data"),
  };
}
