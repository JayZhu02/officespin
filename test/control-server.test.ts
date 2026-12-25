import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { AuthServer, type AuthServerAddress } from "../src/auth-server.js";
import { startServerOnFetchSafePort } from "./support/safe-ephemeral-port.js";
import type { AppConfig } from "../src/config.js";
import { UserVisibleError } from "../src/errors.js";
import type {
  SpotifyDevice,
  SpotifyPlaybackState,
  SpotifyQueue,
  SpotifyTrack,
} from "../src/spotify-types.js";

const activeDevice: SpotifyDevice = {
  id: "office-computer",
  name: "Office computer",
  type: "Computer",
  is_active: true,
  is_private_session: false,
  is_restricted: false,
  volume_percent: 37,
};

function track(index = 1): SpotifyTrack {
  return {
    id: `track-${index}`,
    uri: `spotify:track:track-${index}`,
    name: `Track ${index}`,
    duration_ms: 180_000 + index,
    explicit: false,
    artists: [{ id: "artist-1", name: "Artist" }],
    album: {
      name: "Album",
      images: [{ url: `https://i.scdn.co/image/${index}`, width: 640, height: 640 }],
    },
    external_urls: { spotify: `https://open.spotify.com/track/track-${index}` },
  };
}

class FakeSpotify {
  authorized = false;
  selectedDeviceId: string | undefined;
  playback: SpotifyPlaybackState | undefined;
  queue: SpotifyQueue = { currently_playing: null, queue: [] };
  devices: SpotifyDevice[] = [];
  readonly calls: Array<{ method: string; args: unknown[] }> = [];
  readonly failures = new Map<string, Error>();

  isAuthorized(): boolean {
    return this.authorized;
  }

  createAuthorizationUrl(state: string): string {
    this.calls.push({ method: "createAuthorizationUrl", args: [state] });
    return `https://accounts.example/authorize?state=${encodeURIComponent(state)}`;
  }

  async exchangeAuthorizationCode(code: string): Promise<void> {
    this.maybeThrow("exchangeAuthorizationCode");
    this.calls.push({ method: "exchangeAuthorizationCode", args: [code] });
    this.authorized = true;
  }

  async getPlaybackState(): Promise<SpotifyPlaybackState | undefined> {
    this.maybeThrow("getPlaybackState");
    return this.playback;
  }

  async getQueue(): Promise<SpotifyQueue> {
    this.maybeThrow("getQueue");
    return this.queue;
  }

  async getDevices(): Promise<SpotifyDevice[]> {
    this.maybeThrow("getDevices");
    return this.devices;
  }

  getSelectedDeviceId(): string | undefined {
    return this.selectedDeviceId;
  }

  async resume(): Promise<void> {
    this.record("resume");
  }

  async pause(): Promise<void> {
    this.record("pause");
  }

  async skipToNext(): Promise<void> {
    this.record("skipToNext");
  }

  async skipToPrevious(): Promise<void> {
    this.record("skipToPrevious");
  }

  async setVolume(volumePercent: number): Promise<void> {
    this.record("setVolume", volumePercent);
  }

  async selectDevice(deviceId: string, play: boolean): Promise<SpotifyDevice> {
    this.record("selectDevice", deviceId, play);
    this.selectedDeviceId = deviceId;
    return this.devices.find((device) => device.id === deviceId) ?? activeDevice;
  }

  private record(method: string, ...args: unknown[]): void {
    this.maybeThrow(method);
    this.calls.push({ method, args });
  }

  private maybeThrow(method: string): void {
    const failure = this.failures.get(method);
    if (failure) throw failure;
  }
}

function config(host = "127.0.0.1"): AppConfig {
  return {
    dingtalk: {
      clientId: "test-client",
      clientSecret: "test-secret",
      adminUserIds: new Set(),
      maxQueuedMessages: 100,
      busyReplyCooldownMs: 60_000,
    },
    spotify: {
      clientId: "spotify-client",
      clientSecret: "spotify-secret",
      redirectUri: "http://127.0.0.1:3000/auth/spotify/callback",
    },
    server: { host, port: 3000 },
    policy: {
      allowExplicit: false,
      duplicateWindowMinutes: 180,
      searchResultMinutes: 10,
    },
    dataDir: ".test-data",
  };
}

async function withServer(
  spotify: FakeSpotify,
  run: (address: AuthServerAddress, webRoot: string) => Promise<void>,
  options: { buildWeb?: boolean } = {},
): Promise<void> {
  const webRoot = await mkdtemp(path.join(tmpdir(), "jukebox-control-"));
  if (options.buildWeb ?? true) {
    await mkdir(path.join(webRoot, "assets"));
    await writeFile(path.join(webRoot, "index.html"), "<!doctype html><title>Player</title>", "utf8");
    await writeFile(path.join(webRoot, "assets", "index-AbCdEf12.js"), "export {};", "utf8");
  }

  const server = new AuthServer(config(), spotify, { port: 0, webRoot });
  try {
    const address = await startServerOnFetchSafePort(server);
    await run(address, webRoot);
  } finally {
    await server.stop();
    await rm(webRoot, { recursive: true, force: true });
  }
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

function mutationHeaders(origin: string): Record<string, string> {
  return { "Content-Type": "application/json", Origin: origin };
}

test("serves the built player with safe headers, cache policy, HEAD, and traversal protection", async () => {
  await withServer(new FakeSpotify(), async ({ url }) => {
    const indexResponse = await fetch(`${url}/`);
    assert.equal(indexResponse.status, 200);
    assert.equal(indexResponse.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(indexResponse.headers.get("cache-control"), "no-store");
    assert.match(indexResponse.headers.get("content-security-policy") ?? "", /img-src 'self' https: data:/);
    assert.equal(indexResponse.headers.get("access-control-allow-origin"), null);
    assert.match(await indexResponse.text(), /Player/);

    const settingsResponse = await fetch(`${url}/settings`);
    assert.equal(settingsResponse.status, 200);
    assert.equal(settingsResponse.headers.get("cache-control"), "no-store");
    assert.match(await settingsResponse.text(), /Player/);

    const assetResponse = await fetch(`${url}/assets/index-AbCdEf12.js`);
    assert.equal(assetResponse.status, 200);
    assert.equal(assetResponse.headers.get("content-type"), "text/javascript; charset=utf-8");
    assert.equal(assetResponse.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(await assetResponse.text(), "export {};");

    const headResponse = await fetch(`${url}/assets/index-AbCdEf12.js`, { method: "HEAD" });
    assert.equal(headResponse.status, 200);
    assert.equal(headResponse.headers.get("content-length"), String(Buffer.byteLength("export {};")));
    assert.equal(await headResponse.text(), "");

    const traversalResponse = await fetch(`${url}/assets/%2e%2e%5cindex.html`);
    assert.equal(traversalResponse.status, 400);
    assert.doesNotMatch(await traversalResponse.text(), /<title>Player<\/title>/);

    const missingResponse = await fetch(`${url}/assets/missing.js`);
    assert.equal(missingResponse.status, 404);
  });
});

test("renders a local authorization fallback when the web build is absent", async () => {
  await withServer(
    new FakeSpotify(),
    async ({ url }) => {
      const response = await fetch(`${url}/`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.match(await response.text(), /href="\/auth\/spotify"/);
    },
    { buildWeb: false },
  );
});

test("health and unauthorized read endpoints return renderable empty state", async () => {
  await withServer(new FakeSpotify(), async ({ url }) => {
    const healthResponse = await fetch(`${url}/health`);
    assert.equal(healthResponse.status, 200);
    const health = await json(healthResponse);
    assert.equal(health.ok, true);
    assert.equal(health.spotifyAuthorized, false);

    const playerResponse = await fetch(`${url}/api/player`);
    assert.equal(playerResponse.status, 200);
    assert.deepEqual(await json(playerResponse), {
      authorized: false,
      playback: null,
      selectedDeviceId: null,
    });

    const queueResponse = await fetch(`${url}/api/queue`);
    assert.equal(queueResponse.status, 200);
    assert.deepEqual(await json(queueResponse), {
      currentlyPlaying: null,
      totalItems: 0,
      items: [],
      estimatedAt: null,
      totalEstimatedWaitMs: null,
    });

    const devicesResponse = await fetch(`${url}/api/devices`);
    assert.equal(devicesResponse.status, 200);
    assert.deepEqual(await json(devicesResponse), { items: [], selectedDeviceId: null });
  });
});

test("unauthorized mutations return the shared 401 error shape without invoking Spotify", async () => {
  const spotify = new FakeSpotify();
  await withServer(spotify, async ({ url }) => {
    const response = await fetch(`${url}/api/player/actions`, {
      method: "POST",
      headers: mutationHeaders(url),
      body: JSON.stringify({ action: "play" }),
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await json(response), {
      error: "SPOTIFY_NOT_AUTHORIZED",
      message: "Spotify 尚未连接，请先完成授权。",
    });
    assert.deepEqual(spotify.calls, []);
  });
});

test("authorized read endpoints expose only the stable camelCase DTOs", async () => {
  const spotify = new FakeSpotify();
  spotify.authorized = true;
  spotify.selectedDeviceId = activeDevice.id ?? undefined;
  spotify.playback = {
    is_playing: true,
    progress_ms: 12_345,
    item: track(),
    device: activeDevice,
  };
  spotify.queue = {
    currently_playing: track(),
    queue: Array.from({ length: 35 }, (_, index) => track(index + 2)),
  };
  spotify.devices = [
    activeDevice,
    {
      ...activeDevice,
      id: "restricted-speaker",
      name: "Restricted speaker",
      is_active: false,
      is_restricted: true,
      volume_percent: null,
    },
  ];

  await withServer(spotify, async ({ url }) => {
    const player = await json(await fetch(`${url}/api/player`));
    assert.equal(player.authorized, true);
    assert.equal(player.selectedDeviceId, "office-computer");
    const playback = player.playback as Record<string, unknown>;
    assert.equal(playback.isPlaying, true);
    assert.equal(playback.progressMs, 12_345);
    assert.equal("is_playing" in playback, false);
    const playerItem = playback.item as Record<string, unknown>;
    assert.equal(playerItem.durationMs, 180_001);
    assert.equal(playerItem.imageUrl, "https://i.scdn.co/image/1");

    const queue = await json(await fetch(`${url}/api/queue`));
    const queueItems = queue.items as Array<Record<string, unknown>>;
    assert.equal(queueItems.length, 30);
    assert.deepEqual(queueItems.map((item) => item.position), Array.from({ length: 30 }, (_, index) => index + 1));

    const devices = await json(await fetch(`${url}/api/devices`));
    assert.equal(devices.selectedDeviceId, "office-computer");
    const deviceItems = devices.items as Array<Record<string, unknown>>;
    assert.equal(deviceItems[0]?.isSelected, true);
    assert.equal(deviceItems[1]?.isRestricted, true);
    assert.equal("is_restricted" in (deviceItems[1] ?? {}), false);
  });
});

test("all player mutation routes validate and dispatch their exact payload", async () => {
  const spotify = new FakeSpotify();
  spotify.authorized = true;
  spotify.devices = [activeDevice];

  await withServer(spotify, async ({ url }) => {
    const actions = [
      ["play", "resume"],
      ["pause", "pause"],
      ["next", "skipToNext"],
      ["previous", "skipToPrevious"],
    ] as const;
    for (const [action] of actions) {
      const response = await fetch(`${url}/api/player/actions`, {
        method: "POST",
        headers: mutationHeaders(url),
        body: JSON.stringify({ action }),
      });
      assert.equal(response.status, 204);
    }

    const volumeResponse = await fetch(`${url}/api/player/volume`, {
      method: "PUT",
      headers: mutationHeaders(url),
      body: JSON.stringify({ volumePercent: 73 }),
    });
    assert.equal(volumeResponse.status, 204);

    const deviceResponse = await fetch(`${url}/api/player/device`, {
      method: "PUT",
      headers: mutationHeaders(url),
      body: JSON.stringify({ deviceId: " office-computer ", play: true }),
    });
    assert.equal(deviceResponse.status, 204);

    assert.deepEqual(spotify.calls, [
      { method: "resume", args: [] },
      { method: "pause", args: [] },
      { method: "skipToNext", args: [] },
      { method: "skipToPrevious", args: [] },
      { method: "setVolume", args: [73] },
      { method: "selectDevice", args: ["office-computer", true] },
    ]);
  });
});

test("mutation routes reject cross-origin, unknown fields, bad values, media types, and large bodies", async () => {
  const spotify = new FakeSpotify();
  spotify.authorized = true;

  await withServer(spotify, async ({ url }) => {
    const crossOrigin = await fetch(`${url}/api/player/actions`, {
      method: "POST",
      headers: mutationHeaders("https://evil.example"),
      body: JSON.stringify({ action: "play" }),
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal((await json(crossOrigin)).error, "CROSS_ORIGIN_BLOCKED");

    const unknownField = await fetch(`${url}/api/player/actions`, {
      method: "POST",
      headers: mutationHeaders(url),
      body: JSON.stringify({ action: "play", surprise: true }),
    });
    assert.equal(unknownField.status, 400);
    assert.equal((await json(unknownField)).error, "INVALID_REQUEST_FIELDS");

    const invalidVolume = await fetch(`${url}/api/player/volume`, {
      method: "PUT",
      headers: mutationHeaders(url),
      body: JSON.stringify({ volumePercent: 50.5 }),
    });
    assert.equal(invalidVolume.status, 400);
    assert.equal((await json(invalidVolume)).error, "INVALID_VOLUME");

    const missingPlay = await fetch(`${url}/api/player/device`, {
      method: "PUT",
      headers: mutationHeaders(url),
      body: JSON.stringify({ deviceId: "office-computer" }),
    });
    assert.equal(missingPlay.status, 400);
    assert.equal((await json(missingPlay)).error, "INVALID_REQUEST_FIELDS");

    const wrongMediaType = await fetch(`${url}/api/player/actions`, {
      method: "POST",
      headers: { Origin: url, "Content-Type": "text/plain" },
      body: JSON.stringify({ action: "play" }),
    });
    assert.equal(wrongMediaType.status, 415);
    assert.equal((await json(wrongMediaType)).error, "JSON_REQUIRED");

    const largeBody = await fetch(`${url}/api/player/actions`, {
      method: "POST",
      headers: mutationHeaders(url),
      body: JSON.stringify({ action: "play", padding: "x".repeat(9_000) }),
    });
    assert.equal(largeBody.status, 413);
    assert.equal((await json(largeBody)).error, "BODY_TOO_LARGE");

    const wrongMethod = await fetch(`${url}/api/player/actions`, { method: "GET" });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");
    assert.deepEqual(spotify.calls, []);
  });
});

test("Spotify and unexpected failures map to conflict, rate-limit, upstream, and internal errors", async (context) => {
  context.mock.method(console, "error", () => undefined);
  const scenarios = [
    [new UserVisibleError("Device offline", "DEVICE_NOT_FOUND"), 409, "DEVICE_NOT_FOUND"],
    [new UserVisibleError("Slow down", "SPOTIFY_RATE_LIMITED"), 429, "SPOTIFY_RATE_LIMITED"],
    [new UserVisibleError("Network failed", "SPOTIFY_NETWORK"), 502, "SPOTIFY_NETWORK"],
    [
      new UserVisibleError("Upstream failed", "SPOTIFY_UPSTREAM_UNAVAILABLE"),
      502,
      "SPOTIFY_UPSTREAM_UNAVAILABLE",
    ],
    [new Error("unexpected"), 500, "INTERNAL_ERROR"],
  ] as const;

  for (const [failure, expectedStatus, expectedCode] of scenarios) {
    const spotify = new FakeSpotify();
    spotify.authorized = true;
    spotify.failures.set("skipToNext", failure);
    await withServer(spotify, async ({ url }) => {
      const response = await fetch(`${url}/api/player/actions`, {
        method: "POST",
        headers: mutationHeaders(url),
        body: JSON.stringify({ action: "next" }),
      });
      assert.equal(response.status, expectedStatus);
      assert.equal((await json(response)).error, expectedCode);
    });
  }
});

test("OAuth requires matching state and cookie, exchanges once, then redirects to the player", async () => {
  const spotify = new FakeSpotify();
  await withServer(spotify, async ({ url }) => {
    const begin = await fetch(`${url}/auth/spotify`, { redirect: "manual" });
    assert.equal(begin.status, 302);
    assert.equal(begin.headers.get("cache-control"), "no-store");
    const authorizationLocation = begin.headers.get("location");
    assert.ok(authorizationLocation);
    const state = new URL(authorizationLocation).searchParams.get("state");
    assert.ok(state);
    const cookie = begin.headers.get("set-cookie")?.split(";", 1)[0];
    assert.ok(cookie);
    assert.ok(cookie.startsWith("spotify_oauth_state="));

    const invalid = await fetch(
      `${url}/auth/spotify/callback?code=bad&state=wrong-state`,
      { headers: { Cookie: cookie }, redirect: "manual" },
    );
    assert.equal(invalid.status, 400);

    const callback = await fetch(
      `${url}/auth/spotify/callback?code=valid-code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: cookie }, redirect: "manual" },
    );
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get("location"), "/?spotify=connected");
    assert.match(callback.headers.get("set-cookie") ?? "", /Max-Age=0/);
    assert.deepEqual(
      spotify.calls.filter((call) => call.method === "exchangeAuthorizationCode"),
      [{ method: "exchangeAuthorizationCode", args: ["valid-code"] }],
    );

    const replay = await fetch(
      `${url}/auth/spotify/callback?code=replay&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: cookie }, redirect: "manual" },
    );
    assert.equal(replay.status, 400);
  });
});

test("refuses to listen on a non-loopback interface", async () => {
  const server = new AuthServer(config("0.0.0.0"), new FakeSpotify(), { port: 0 });
  await assert.rejects(server.start(), /只能监听本机回环地址/);
  assert.equal(server.getAddress(), undefined);
});

test("serves /api/leaderboard, /api/queue/random, and /api/queue/playlist with Simplified Chinese artists", async () => {
  const spotify = new FakeSpotify();
  spotify.authorized = true;
  const server = new AuthServer(config(), spotify, {
    port: 0,
    requestLedger: {
      matchQueueRequests: () => [],
      getLeaderboard: (_limit, _now, period = "all") => ({
        period,
        sinceAt: Date.UTC(2026, 11, 20),
        totalRequests: period === "today" ? 1 : 4,
        topTracks: [
          {
            trackUri: "spotify:track:jay1",
            trackName: "愛在西元前",
            artists: "Jay Chou",
            count: period === "today" ? 1 : 3,
            lastRequestedAt: Date.now(),
          },
        ],
        topRequesters: [{ requestedByName: "小林", count: period === "today" ? 1 : 3 }],
      }),
    },
    jukebox: {
      searchTracksForWeb: async () => [],
      queueTrackForWeb: async () => {
        throw new Error("unused");
      },
      queueRandomForWeb: async (requestedByName) => ({
        kind: "queued",
        text: "queued",
        track: {
          id: "r1",
          uri: "spotify:track:r1",
          name: "大風吹",
          duration_ms: 210_000,
          explicit: false,
          artists: [{ id: "a1", name: "No Party For Cao Dong" }],
          album: { name: "醜奴兒" },
        },
        deviceName: "办公室音箱",
        queueEstimate: "第 1 首",
        position: 1,
        estimatedWaitMs: 60_000,
        alreadyQueued: false,
        requestedByName: requestedByName ?? "网页控制台",
        persisted: true,
      }),
      queuePlaylistForWeb: async (query, requestedByName) => ({
        kind: "batch_queued",
        text: "batch",
        sourceTitle: `${query}歌单`,
        tracks: [
          {
            id: "p1",
            uri: "spotify:track:p1",
            name: "晴天",
            duration_ms: 269_000,
            explicit: false,
            artists: [{ id: "a2", name: "Jay Chou" }],
            album: { name: "葉惠美" },
          },
        ],
        skippedCount: 0,
        deviceName: "办公室音箱",
        requestedByName: requestedByName ?? "网页控制台",
      }),
    },
  });
  const address = await startServerOnFetchSafePort(server);
  try {
    const boardRes = await fetch(`${address.url}/api/leaderboard`);
    assert.equal(boardRes.status, 200);
    const board = await json(boardRes);
    assert.equal(board.period, "all");
    assert.equal(board.sinceAt, new Date(Date.UTC(2026, 11, 20)).toISOString());
    assert.equal(board.totalRequests, 4);
    assert.equal((board.topTracks as Array<{ artists: string }>)[0]?.artists, "周杰伦");

    const todayBoardRes = await fetch(`${address.url}/api/leaderboard?period=today`);
    assert.equal(todayBoardRes.status, 200);
    const todayBoard = await json(todayBoardRes);
    assert.equal(todayBoard.period, "today");
    assert.equal(todayBoard.totalRequests, 1);

    const randomRes = await fetch(`${address.url}/api/queue/random`, {
      method: "POST",
      headers: mutationHeaders(address.url),
      body: JSON.stringify({ requestedByName: "阿哲" }),
    });
    assert.equal(randomRes.status, 200);
    const randomBody = await json(randomRes);
    assert.equal(randomBody.artists, "草东没有派对");
    assert.equal(randomBody.requestedByName, "阿哲");

    const playlistRes = await fetch(`${address.url}/api/queue/playlist`, {
      method: "POST",
      headers: mutationHeaders(address.url),
      body: JSON.stringify({ query: "轻音乐", requestedByName: "小林" }),
    });
    assert.equal(playlistRes.status, 200);
    const playlistBody = await json(playlistRes);
    assert.equal(playlistBody.sourceTitle, "轻音乐歌单");
    assert.equal((playlistBody.tracks as Array<{ artists: string }>)[0]?.artists, "周杰伦");
  } finally {
    await server.stop();
  }
});
