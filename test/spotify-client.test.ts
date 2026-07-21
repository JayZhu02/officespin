import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import axios, { type AxiosRequestConfig, type AxiosResponse } from "axios";

import type { AppConfig } from "../src/config.js";
import { UserVisibleError } from "../src/errors.js";
import { parseSpotifyTrackId, SpotifyClient } from "../src/spotify-client.js";
import type { SpotifyDevice, SpotifyTrack } from "../src/spotify-types.js";
import type { SpotifyTokenStore, StoredSpotifyToken } from "../src/token-store.js";

const TRACK_ID = "4uLU6hMCjMI75M1A2tKUQC";

test("extracts a track ID from Spotify URI and web URL forms", () => {
  assert.equal(parseSpotifyTrackId(`spotify:track:${TRACK_ID}`), TRACK_ID);
  assert.equal(
    parseSpotifyTrackId(`https://open.spotify.com/track/${TRACK_ID}?si=abc123`),
    TRACK_ID,
  );
  assert.equal(
    parseSpotifyTrackId(`https://open.spotify.com/intl-zh/track/${TRACK_ID}`),
    TRACK_ID,
  );
  assert.equal(
    parseSpotifyTrackId(`https://open.spotify.com/embed/track/${TRACK_ID}`),
    TRACK_ID,
  );
});

test("accepts surrounding whitespace for a Spotify URI", () => {
  assert.equal(parseSpotifyTrackId(`  spotify:track:${TRACK_ID}\n`), TRACK_ID);
});

test("rejects non-Spotify hosts, non-track URLs, and malformed IDs", () => {
  assert.equal(parseSpotifyTrackId(`https://example.com/track/${TRACK_ID}`), undefined);
  assert.equal(parseSpotifyTrackId(`https://open.spotify.com/album/${TRACK_ID}`), undefined);
  assert.equal(parseSpotifyTrackId("https://open.spotify.com/track/short"), undefined);
  assert.equal(parseSpotifyTrackId("spotify:album:4uLU6hMCjMI75M1A2tKUQC"), undefined);
  assert.equal(parseSpotifyTrackId("not a URL"), undefined);
});

const DEVICES: SpotifyDevice[] = [
  {
    id: "office-id",
    is_active: true,
    is_private_session: false,
    is_restricted: false,
    name: "Office Speaker",
    type: "Computer",
    volume_percent: 45,
  },
  {
    id: "phone-id",
    is_active: false,
    is_private_session: false,
    is_restricted: false,
    name: "Phone",
    type: "Smartphone",
    volume_percent: 80,
  },
];

const TRACK: SpotifyTrack = {
  id: TRACK_ID,
  uri: `spotify:track:${TRACK_ID}`,
  name: "Test Track",
  duration_ms: 180_000,
  explicit: false,
  artists: [{ id: "artist-id", name: "Test Artist" }],
};

test("transfers playback and routes every player control to the web-selected device", async (t) => {
  const requests: AxiosRequestConfig[] = [];
  installSpotifyApiMock(t, (config) => {
    requests.push(config);
    if (config.url?.endsWith("/me/player/devices")) {
      return axiosResponse({ devices: DEVICES });
    }
    return axiosResponse(undefined, 204);
  });

  const client = await createAuthorizedClient();
  const selected = await client.selectDevice(" phone-id ", true);

  assert.equal(selected.id, "phone-id");
  assert.equal(client.getSelectedDeviceId(), "phone-id");

  await client.skipToPrevious();
  await client.skipToNext();
  await client.pause();
  await client.resume();
  await client.setVolume(61);
  await client.addToQueue(TRACK);

  const transfer = requests.find(
    (request) => request.method === "PUT" && request.url?.endsWith("/v1/me/player"),
  );
  assert.ok(transfer);
  assert.deepEqual(JSON.parse(String(transfer.data)), {
    device_ids: ["phone-id"],
    play: true,
  });

  for (const endpoint of ["previous", "next", "pause", "play", "volume", "queue"]) {
    const request = requests.find((candidate) => candidate.url?.includes(`/me/player/${endpoint}`));
    assert.ok(request, `missing ${endpoint} request`);
    assert.equal(new URL(request.url ?? "").searchParams.get("device_id"), "phone-id");
  }
});

test("uses SPOTIFY_DEVICE_NAME as a fallback until a web device is selected", async (t) => {
  const requests: AxiosRequestConfig[] = [];
  installSpotifyApiMock(t, (config) => {
    requests.push(config);
    if (config.url?.endsWith("/me/player/devices")) {
      return axiosResponse({ devices: DEVICES });
    }
    return axiosResponse(undefined, 204);
  });

  const client = await createAuthorizedClient({ deviceName: "Office Speaker" });
  await client.skipToNext();
  await client.selectDevice("phone-id");
  await client.pause();

  const nextRequest = requests.find((request) => request.url?.includes("/me/player/next"));
  const pauseRequest = requests.find((request) => request.url?.includes("/me/player/pause"));
  assert.ok(nextRequest);
  assert.ok(pauseRequest);
  assert.equal(new URL(nextRequest.url ?? "").searchParams.get("device_id"), "office-id");
  assert.equal(new URL(pauseRequest.url ?? "").searchParams.get("device_id"), "phone-id");

  const transfer = requests.find(
    (request) => request.method === "PUT" && request.url?.endsWith("/v1/me/player"),
  );
  assert.ok(transfer);
  assert.deepEqual(JSON.parse(String(transfer.data)), {
    device_ids: ["phone-id"],
    play: false,
  });
});

test("rejects missing and restricted devices before transferring playback", async (t) => {
  const restricted: SpotifyDevice = {
    ...DEVICES[1]!,
    id: "restricted-id",
    name: "Restricted TV",
    is_restricted: true,
  };
  const requests: AxiosRequestConfig[] = [];
  installSpotifyApiMock(t, (config) => {
    requests.push(config);
    if (config.url?.endsWith("/me/player/devices")) {
      return axiosResponse({ devices: [...DEVICES, restricted] });
    }
    return axiosResponse(undefined, 204);
  });

  const client = await createAuthorizedClient();

  await assert.rejects(
    client.selectDevice("missing-id"),
    (error: unknown) =>
      error instanceof UserVisibleError &&
      error.code === "DEVICE_NOT_FOUND" &&
      error.message.includes("刷新设备列表"),
  );
  await assert.rejects(
    client.selectDevice("restricted-id"),
    (error: unknown) =>
      error instanceof UserVisibleError &&
      error.code === "DEVICE_RESTRICTED" &&
      error.message.includes("不允许远程控制"),
  );
  await assert.rejects(
    client.selectDevice("  "),
    (error: unknown) => error instanceof UserVisibleError && error.code === "DEVICE_ID_REQUIRED",
  );

  assert.equal(client.getSelectedDeviceId(), undefined);
  assert.equal(
    requests.filter((request) => request.method === "PUT" && request.url?.endsWith("/v1/me/player")).length,
    0,
  );
});

test("reports when the selected device goes offline before a later control", async (t) => {
  let devices = DEVICES;
  installSpotifyApiMock(t, (config) => {
    if (config.url?.endsWith("/me/player/devices")) {
      return axiosResponse({ devices });
    }
    return axiosResponse(undefined, 204);
  });

  const client = await createAuthorizedClient();
  await client.selectDevice("phone-id");
  devices = DEVICES.filter((device) => device.id !== "phone-id");

  await assert.rejects(
    client.resume(),
    (error: unknown) =>
      error instanceof UserVisibleError &&
      error.code === "DEVICE_NOT_FOUND" &&
      error.message.includes("已经离线"),
  );
  assert.equal(client.getSelectedDeviceId(), "phone-id");
});

test("retries one transient network failure for read-only Spotify requests", async (t) => {
  let requests = 0;
  installSpotifyApiMock(t, () => {
    requests += 1;
    if (requests === 1) {
      throw Object.assign(new Error("socket reset"), { code: "ECONNRESET" });
    }
    return axiosResponse({
      tracks: {
        items: [TRACK],
      },
    });
  });

  const client = await createAuthorizedClient({ proxyUrl: "http://127.0.0.1:7897" });
  const tracks = await client.searchTracks("Test Track", true, 1);

  assert.equal(requests, 2);
  assert.deepEqual(tracks, [TRACK]);
});

test("does not retry player mutations after a network failure", async (t) => {
  let queueRequests = 0;
  installSpotifyApiMock(t, (config) => {
    if (config.url?.endsWith("/me/player/devices")) {
      return axiosResponse({ devices: DEVICES });
    }
    if (config.url?.includes("/me/player/queue")) {
      queueRequests += 1;
      throw Object.assign(new Error("socket reset"), { code: "ECONNRESET" });
    }
    return axiosResponse(undefined, 204);
  });

  const client = await createAuthorizedClient({ proxyUrl: "http://127.0.0.1:7897" });
  await assert.rejects(
    client.addToQueue(TRACK),
    (error: unknown) =>
      error instanceof UserVisibleError &&
      error.code === "SPOTIFY_NETWORK" &&
      error.message.includes("本机代理"),
  );

  assert.equal(queueRequests, 1);
});

async function createAuthorizedClient(
  overrides: Partial<AppConfig["spotify"]> = {},
): Promise<SpotifyClient> {
  const config: AppConfig["spotify"] = {
    clientId: "client-id",
    clientSecret: "client-secret",
    redirectUri: "http://127.0.0.1:3000/auth/spotify/callback",
    ...overrides,
  };
  const storedToken: StoredSpotifyToken = {
    accessToken: "access-token",
    refreshToken: "refresh-token",
    expiresAt: Date.now() + 60 * 60 * 1_000,
    scope: "user-modify-playback-state user-read-playback-state",
    tokenType: "Bearer",
  };
  const tokenStore = {
    load: async () => storedToken,
    save: async () => undefined,
  } as unknown as SpotifyTokenStore;
  const client = new SpotifyClient(config, tokenStore);
  await client.initialize();
  return client;
}

function installSpotifyApiMock(
  t: TestContext,
  handler: (config: AxiosRequestConfig) => AxiosResponse | Promise<AxiosResponse>,
): void {
  const target = axios as unknown as {
    request(config: AxiosRequestConfig): Promise<AxiosResponse>;
  };
  t.mock.method(target, "request", handler);
}

function axiosResponse<T>(data: T, status = 200): AxiosResponse<T> {
  return {
    data,
    status,
    statusText: status === 204 ? "No Content" : "OK",
    headers: {},
    config: {},
  } as AxiosResponse<T>;
}
