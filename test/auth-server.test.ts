import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { AdminSettingsResponse } from "../src/admin-settings-service.js";
import { AuthServer, type AuthServerOptions } from "../src/auth-server.js";
import { startServerOnFetchSafePort } from "./support/safe-ephemeral-port.js";
import type { AppConfig } from "../src/config.js";
import type { SyncState } from "../src/control-api.js";
import type {
  SpotifyDevice,
  SpotifyPlaybackState,
  SpotifyQueue,
  SpotifyTrack,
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

function queuedTrack(index: number, uri = `spotify:track:${index}`): SpotifyTrack {
  return {
    id: `track-${index}`,
    uri,
    name: `Track ${index}`,
    duration_ms: 180_000,
    explicit: false,
    artists: [{ id: "artist", name: "Artist" }],
    album: { name: "Album", images: [] },
    external_urls: { spotify: `https://open.spotify.com/track/${index}` },
  };
}

class FakeSpotify {
  readonly actions: string[] = [];
  configured = true;
  selectedDeviceId?: string;
  failPlayback = false;
  failQueue = false;
  failDevices = false;
  failSync = false;
  queue: SpotifyQueue = { currently_playing: null, queue: [] };
  syncState: SyncState = {
    status: "fresh",
    lastSuccessfulAt: "2026-07-21T06:00:00.000Z",
    resourceLastSuccessfulAt: {
      playback: "2026-07-21T06:00:00.000Z",
      queue: "2026-07-21T06:00:00.000Z",
      devices: "2026-07-21T06:00:00.000Z",
    },
    nextCheckAt: null,
    nextRetryAt: null,
    consecutiveFailures: 0,
    staleResources: [],
  };

  isAuthorized(): boolean {
    return true;
  }

  isConfigured(): boolean {
    return this.configured;
  }

  createAuthorizationUrl(state: string): string {
    return `https://accounts.spotify.test/authorize?state=${encodeURIComponent(state)}`;
  }

  async exchangeAuthorizationCode(): Promise<void> {}

  async getPlaybackState(): Promise<SpotifyPlaybackState> {
    if (this.failPlayback) throw new Error("playback unavailable");
    return {
      is_playing: true,
      progress_ms: 30_000,
      item: null,
      device: phone,
    };
  }

  async getQueue(): Promise<SpotifyQueue> {
    if (this.failQueue) throw new Error("queue unavailable");
    return this.queue;
  }

  async getDevices(): Promise<SpotifyDevice[]> {
    if (this.failDevices) throw new Error("devices unavailable");
    return [desktop, phone];
  }

  getSelectedDeviceId(): string | undefined {
    return this.selectedDeviceId;
  }

  getSyncState() {
    if (this.failSync) throw new Error("sync unavailable");
    return this.syncState;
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
    droppedMessages: number;
    status: "stopped" | "connecting" | "connected" | "reconnecting" | "disconnected";
  },
  requestLedger?: AuthServerOptions["requestLedger"],
  adminSettings?: AuthServerOptions["adminSettings"],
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
    requestLedger,
    adminSettings,
  });

  try {
    const address = await startServerOnFetchSafePort(server);
    await run(address.url, spotify);
  } finally {
    await server.stop();
    await rm(webRoot, { recursive: true, force: true });
  }
}

interface AdminSettingsCall {
  method: "get" | "update" | "test" | "activate";
  platform?: "dingtalk" | "feishu";
  body?: unknown;
}

function createAdminSettingsStub(): {
  calls: AdminSettingsCall[];
  response: AdminSettingsResponse;
  service: NonNullable<AuthServerOptions["adminSettings"]>;
} {
  const calls: AdminSettingsCall[] = [];
  const response: AdminSettingsResponse = {
    schemaVersion: 1,
    revision: 7,
    settings: {
      activeChatPlatform: "feishu",
      feishu: {
        appId: "cli_saved",
        requireMention: true,
        allowDirectMessages: true,
        adminOpenIds: ["ou_admin"],
      },
      dingtalk: {
        clientId: "ding-saved",
        adminIds: ["ding-admin"],
        queueLimit: 100,
        busyCooldownSeconds: 60,
      },
      spotify: {
        clientId: "spotify-saved",
        deviceName: "Office Desktop",
        proxyUrl: "",
      },
      requestPolicy: {
        allowExplicit: false,
        deduplicateWindowMinutes: 180,
        searchSessionMinutes: 10,
      },
    },
    secrets: {
      "dingtalk.clientSecret": {
        configured: true,
        source: "environment",
        environmentConfigured: true,
      },
      "feishu.appSecret": {
        configured: true,
        source: "web",
        environmentConfigured: false,
      },
      "spotify.clientSecret": {
        configured: false,
        source: "unset",
        environmentConfigured: false,
      },
    },
    platforms: [
      {
        platform: "dingtalk",
        active: false,
        connected: false,
        reconnecting: false,
        message: null,
      },
      {
        platform: "feishu",
        active: true,
        connected: true,
        reconnecting: false,
        message: null,
      },
    ],
    bootstrap: {
      host: "127.0.0.1",
      port: 3000,
      dataDir: "data",
      logDir: "logs",
    },
    runtime: {
      appVersion: "test",
      nodeVersion: process.versions.node,
      uptimeSeconds: 1,
      environment: "test",
    },
    spotifyAuthorized: false,
  };
  const service = {
    async getSettings(): Promise<AdminSettingsResponse> {
      calls.push({ method: "get" });
      return response;
    },
    async updateSettings(body: unknown): Promise<AdminSettingsResponse> {
      calls.push({ method: "update", body });
      return response;
    },
    async testChatPlatform(
      platform: "dingtalk" | "feishu",
      body: unknown,
    ): Promise<{ ok: true; message: string }> {
      calls.push({ method: "test", platform, body });
      return { ok: true, message: `${platform} ok` };
    },
    async activateChatPlatform(
      platform: "dingtalk" | "feishu",
      body: unknown,
    ): Promise<AdminSettingsResponse> {
      calls.push({ method: "activate", platform, body });
      return response;
    },
  } satisfies NonNullable<AuthServerOptions["adminSettings"]>;
  return { calls, response, service };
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
      schemaVersion: number;
      generatedAt: string;
      authorized: boolean;
      playback: { isPlaying: boolean } | null;
      queue: { items: unknown[] };
      devices: Array<{ id: string | null; isSelected: boolean }>;
      selectedDeviceId: string | null;
      sync: { status: string; lastSuccessfulAt: string | null };
      bot: unknown;
    };

    assert.equal(body.schemaVersion, 1);
    assert.ok(Number.isFinite(Date.parse(body.generatedAt)));
    assert.equal(body.authorized, true);
    assert.equal(body.playback?.isPlaying, true);
    assert.deepEqual(body.queue.items, []);
    assert.equal(body.selectedDeviceId, desktop.id);
    assert.equal(body.devices.find((device) => device.id === desktop.id)?.isSelected, true);
    assert.deepEqual(body.sync, {
      status: "fresh",
      lastSuccessfulAt: "2026-07-21T06:00:00.000Z",
      resourceLastSuccessfulAt: {
        playback: "2026-07-21T06:00:00.000Z",
        queue: "2026-07-21T06:00:00.000Z",
        devices: "2026-07-21T06:00:00.000Z",
      },
      nextCheckAt: null,
      nextRetryAt: null,
      consecutiveFailures: 0,
      staleResources: [],
    });
    assert.equal(body.bot, null);
  });
});

test("returns partial snapshot data when one Spotify resource fails", async () => {
  await withServer(async (baseUrl, spotify) => {
    spotify.failQueue = true;

    const response = await fetch(`${baseUrl}/api/snapshot`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      playback: { isPlaying: boolean } | null;
      queue: { totalItems: number; items: unknown[]; estimatedAt: string | null; totalEstimatedWaitMs: number | null };
      devices: unknown[];
      sync: { status: string; staleResources: string[] };
    };

    assert.equal(body.playback?.isPlaying, true);
    assert.equal(body.devices.length, 2);
    assert.deepEqual(body.queue, {
      currentlyPlaying: null,
      totalItems: 0,
      items: [],
      estimatedAt: null,
      totalEstimatedWaitMs: null,
    });
    assert.equal(body.sync.status, "stale");
    assert.deepEqual(body.sync.staleResources, ["queue"]);
  });
});

test("matches request attribution against the complete queue before projecting 30 items", async () => {
  let matchedItemCount = 0;
  const duplicateUri = "spotify:track:duplicate";
  await withServer(async (baseUrl, spotify) => {
    spotify.queue = {
      currently_playing: null,
      queue: [
        queuedTrack(1, duplicateUri),
        ...Array.from({ length: 29 }, (_, index) => queuedTrack(index + 2)),
        queuedTrack(31, duplicateUri),
      ],
    };

    const response = await fetch(`${baseUrl}/api/snapshot`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      queue: { items: Array<{ requestedByName: string | null }> };
    };
    assert.equal(matchedItemCount, 31);
    assert.equal(body.queue.items.length, 30);
    assert.equal(body.queue.items[0]?.requestedByName, null);
    assert.equal(body.queue.items[1]?.requestedByName, "Requester");
  }, undefined, {
    matchQueueRequests(items) {
      matchedItemCount = items.length;
      const counts = new Map<string, number>();
      for (const item of items) {
        if (item.uri) counts.set(item.uri, (counts.get(item.uri) ?? 0) + 1);
      }
      return items.map((item) => item.uri && counts.get(item.uri) === 1
        ? { requestedByName: "Requester", requestedAt: Date.UTC(2026, 6, 21, 6) }
        : null);
    },
  });
});

test("treats stale cached Spotify data as healthy until a resource has never synced", async () => {
  await withServer(async (baseUrl, spotify) => {
    spotify.syncState = {
      ...spotify.syncState,
      status: "stale",
      staleResources: ["playback"],
    };
    const cachedResponse = await fetch(`${baseUrl}/health`);
    assert.equal((await cachedResponse.json() as { status: string }).status, "ok");

    spotify.syncState = {
      ...spotify.syncState,
      resourceLastSuccessfulAt: {
        ...spotify.syncState.resourceLastSuccessfulAt,
        playback: null,
      },
    };
    const emptyResponse = await fetch(`${baseUrl}/health`);
    assert.equal((await emptyResponse.json() as { status: string }).status, "degraded");
  });
});

test("keeps health HTTP 200 while reporting component detail", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      ok: boolean;
      status: string;
      spotify: { authorized: boolean; status: string; metrics: Record<string, number> };
      dingtalk: unknown;
      storage: { status: string; consecutiveFailures: number };
      runtime: { releaseId: string; startedAt: string; uptimeSeconds: number; pid: number };
    };
    assert.equal(body.ok, true);
    assert.equal(body.status, "ok");
    assert.deepEqual(body.spotify, {
      authorized: true,
      status: "fresh",
      lastSuccessfulAt: "2026-07-21T06:00:00.000Z",
      staleResources: [],
      nextCheckAt: null,
      nextRetryAt: null,
      consecutiveFailures: 0,
      metrics: {
        apiAttempts: 0,
        cacheHits: 0,
        coalescedReads: 0,
        staleResponses: 0,
        circuitRejections: 0,
        connectivityChecks: 0,
        recoveryProbes: 0,
      },
    });
    assert.equal(body.dingtalk, null);
    assert.deepEqual(body.storage, {
      status: "ok",
      lastSuccessfulAt: null,
      lastFailureAt: null,
      consecutiveFailures: 0,
    });
    assert.equal(body.runtime.releaseId, "dev");
    assert.ok(Number.isFinite(Date.parse(body.runtime.startedAt)));
    assert.ok(body.runtime.uptimeSeconds >= 0);
    assert.equal(body.runtime.pid, process.pid);
  });
});

test("keeps health HTTP 200 when the sync-state provider throws", async () => {
  await withServer(async (baseUrl, spotify) => {
    spotify.failSync = true;
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      status: string;
      spotify: { status: string; consecutiveFailures: number; staleResources: string[] };
    };
    assert.equal(body.status, "degraded");
    assert.equal(body.spotify.status, "offline");
    assert.equal(body.spotify.consecutiveFailures, 1);
    assert.deepEqual(body.spotify.staleResources, ["playback", "queue", "devices"]);
  });
});

test("keeps liveness HTTP 200 while reporting degraded ledger storage", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/health`);
    assert.equal(response.status, 200);
    const body = await response.json() as {
      status: string;
      storage: { status: string; lastFailureAt: string | null; consecutiveFailures: number };
    };
    assert.equal(body.status, "degraded");
    assert.deepEqual(body.storage, {
      status: "degraded",
      lastSuccessfulAt: null,
      lastFailureAt: "2026-07-21T06:05:00.000Z",
      consecutiveFailures: 2,
    });
  }, undefined, {
    matchQueueRequests: (items) => items.map(() => null),
    getStorageHealth: () => ({
      status: "degraded",
      lastSuccessfulAt: null,
      lastFailureAt: "2026-07-21T06:05:00.000Z",
      consecutiveFailures: 2,
    }),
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
        platform: string;
        connected: boolean;
        reconnecting: boolean;
        queuedMessages: number;
        status: string;
      };
    };
    assert.equal(body.ok, true);
    assert.equal(body.status, "degraded");
    assert.deepEqual(body.dingtalk, {
      platform: "dingtalk",
      connected: false,
      reconnecting: true,
      queuedMessages: 4,
      droppedMessages: 0,
      status: "reconnecting",
    });
  }, () => ({
    connected: false,
    reconnecting: true,
    queuedMessages: 4,
    droppedMessages: 0,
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

test("serves redacted admin settings through the management API", async () => {
  const admin = createAdminSettingsStub();
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/admin/settings`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), admin.response);
    assert.deepEqual(admin.calls, [{ method: "get" }]);
  }, undefined, undefined, admin.service);
});

test("requires Origin for settings writes and forwards same-origin updates", async () => {
  const admin = createAdminSettingsStub();
  const update = {
    revision: 7,
    settings: {
      spotify: { deviceName: "Office Phone" },
    },
    secrets: {},
  };
  await withServer(async (baseUrl) => {
    const missingOrigin = await fetch(`${baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(update),
    });
    assert.equal(missingOrigin.status, 403);
    assert.deepEqual(admin.calls, []);

    const accepted = await fetch(`${baseUrl}/api/admin/settings`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: baseUrl,
      },
      body: JSON.stringify(update),
    });
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), admin.response);
    assert.deepEqual(admin.calls, [{ method: "update", body: update }]);
  }, undefined, undefined, admin.service);
});

test("forwards chat-platform test and activate management routes", async () => {
  const admin = createAdminSettingsStub();
  const testBody = {
    settings: { appId: "cli_candidate" },
    secrets: { appSecret: { mode: "keep" } },
  };
  const activateBody = { revision: 7 };
  await withServer(async (baseUrl) => {
    const tested = await fetch(
      `${baseUrl}/api/admin/chat-platforms/feishu/test`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
        },
        body: JSON.stringify(testBody),
      },
    );
    assert.equal(tested.status, 200);
    assert.deepEqual(await tested.json(), {
      ok: true,
      message: "feishu ok",
    });

    const activated = await fetch(
      `${baseUrl}/api/admin/chat-platforms/dingtalk/activate`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
        },
        body: JSON.stringify(activateBody),
      },
    );
    assert.equal(activated.status, 200);
    assert.deepEqual(await activated.json(), admin.response);
    assert.deepEqual(admin.calls, [
      { method: "test", platform: "feishu", body: testBody },
      { method: "activate", platform: "dingtalk", body: activateBody },
    ]);
  }, undefined, undefined, admin.service);
});

test("shows the settings prompt when Spotify credentials are not configured", async () => {
  await withServer(async (baseUrl, spotify) => {
    spotify.configured = false;
    const response = await fetch(`${baseUrl}/auth/spotify`);
    assert.equal(response.status, 409);
    const body = await response.text();
    assert.match(body, /请先配置 Spotify/);
    assert.match(body, /Client ID 和 Client Secret/);
    assert.match(body, /href="\/settings"/);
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

test("serves /api/search, /api/queue/add (with Origin enforcement), and /api/history", async () => {
  const spotify = new FakeSpotify();
  const sampleTrack = queuedTrack(1, "spotify:track:abc123");
  sampleTrack.name = "晴天";
  sampleTrack.artists = [{ id: "a1", name: "周杰伦" }];
  sampleTrack.catalog_source = {
    provider: "netease",
    id: "185709",
    name: "晴天",
    artists: ["周杰伦"],
    externalUrl: "https://music.163.com/song?id=185709",
  };
  const addedCalls: Array<{ uri: string; requestedByName?: string }> = [];
  const server = new AuthServer(config(), spotify, {
    port: 0,
    requestLedger: {
      matchQueueRequests: () => [],
      getRecentHistory: () => [
        {
          trackUri: sampleTrack.uri,
          trackName: sampleTrack.name,
          artists: "周杰伦",
          requestedByName: "小林",
          requestedAt: Date.parse("2026-12-21T06:00:00.000Z"),
        },
      ],
    },
    jukebox: {
      async searchTracksForWeb(query) {
        if (query === "empty") return [];
        return [sampleTrack];
      },
      async queueTrackForWeb(uri, requestedByName) {
        addedCalls.push({ uri, requestedByName });
        return {
          kind: "queued",
          text: "✅ 已加入播放队列",
          track: sampleTrack,
          deviceName: "办公室音箱",
          queueEstimate: "⏳ 预计第 1 首轮到",
          position: 1,
          estimatedWaitMs: 60_000,
          alreadyQueued: false,
          requestedByName: requestedByName ?? "网页控制台",
          persisted: true,
        };
      },
    },
  });
  const address = await startServerOnFetchSafePort(server);
  try {
    const baseUrl = address.url;

    const searchRes = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent("晴天")}`);
    assert.equal(searchRes.status, 200);
    const searchJson = await searchRes.json() as { query: string; items: Array<Record<string, unknown>> };
    assert.equal(searchJson.query, "晴天");
    assert.equal(searchJson.items.length, 1);
    assert.equal(searchJson.items[0]!.sourceLabel, "网易云音乐");

    const badSearch = await fetch(`${baseUrl}/api/search?q=`);
    assert.equal(badSearch.status, 400);

    const noOriginAdd = await fetch(`${baseUrl}/api/queue/add`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uri: sampleTrack.uri }),
    });
    assert.equal(noOriginAdd.status, 403);

    const addRes = await fetch(`${baseUrl}/api/queue/add`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: baseUrl,
      },
      body: JSON.stringify({ uri: sampleTrack.uri, requestedByName: "前台同事" }),
    });
    assert.equal(addRes.status, 200);
    const addJson = await addRes.json() as Record<string, unknown>;
    assert.equal(addJson.ok, true);
    assert.equal(addJson.trackName, "晴天");
    assert.equal(addJson.requestedByName, "前台同事");
    assert.deepEqual(addedCalls, [{ uri: sampleTrack.uri, requestedByName: "前台同事" }]);

    const historyRes = await fetch(`${baseUrl}/api/history`);
    assert.equal(historyRes.status, 200);
    const historyJson = await historyRes.json() as { items: Array<Record<string, unknown>> };
    assert.equal(historyJson.items.length, 1);
    assert.equal(historyJson.items[0]!.requestedByName, "小林");
    assert.equal(historyJson.items[0]!.requestedAt, "2026-12-21T06:00:00.000Z");
  } finally {
    await server.stop();
  }
});

function config(): AppConfig {
  return {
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
      deviceName: desktop.name,
    },
    server: {
      host: "127.0.0.1",
      port: 3000,
    },
    policy: {
      allowExplicit: false,
      duplicateWindowMinutes: 180,
      searchResultMinutes: 10,
    },
    dataDir: path.join(os.tmpdir(), "jukebox-test-data"),
  };
}
