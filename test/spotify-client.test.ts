import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import axios, { type AxiosRequestConfig, type AxiosResponse } from "axios";

import type { AppConfig } from "../src/config.js";
import {
  ConnectivityMonitor,
  type ConnectivityMonitorLike,
} from "../src/connectivity-monitor.js";
import { UserVisibleError } from "../src/errors.js";
import { SpotifyRuntimeMetrics } from "../src/runtime-metrics.js";
import { SpotifyReadResilience } from "../src/spotify-read-resilience.js";
import {
  parseSpotifyTrackId,
  SpotifyClient,
  type SpotifyClientOptions,
} from "../src/spotify-client.js";
import type {
  SpotifyDevice,
  SpotifyPlaybackState,
  SpotifyQueue,
  SpotifyTrack,
} from "../src/spotify-types.js";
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

const PLAYBACK: SpotifyPlaybackState = {
  is_playing: true,
  progress_ms: 12_000,
  item: TRACK,
  device: DEVICES[0],
};

const QUEUE: SpotifyQueue = {
  currently_playing: TRACK,
  queue: [TRACK],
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

test("seeks to a normalized position on the selected device", async (t) => {
  const requests: AxiosRequestConfig[] = [];
  installSpotifyApiMock(t, (config) => {
    requests.push(config);
    if (config.url?.endsWith("/me/player/devices")) {
      return axiosResponse({ devices: DEVICES });
    }
    return axiosResponse(undefined, 204);
  });

  const client = await createAuthorizedClient();
  await client.selectDevice("phone-id");
  await client.seekToPosition(64_321.7);

  const seekRequest = requests.find((request) => request.url?.includes("/me/player/seek"));
  assert.ok(seekRequest);
  assert.equal(seekRequest.method, "PUT");
  const params = new URL(seekRequest.url ?? "").searchParams;
  assert.equal(params.get("position_ms"), "64322");
  assert.equal(params.get("device_id"), "phone-id");
});

test("disables keep-alive reuse and sets Connection: close for proxied Spotify requests", async (t) => {
  const requests: AxiosRequestConfig[] = [];
  installSpotifyApiMock(t, (config) => {
    requests.push(config);
    return axiosResponse(PLAYBACK);
  });

  const client = await createAuthorizedClient({ proxyUrl: "http://127.0.0.1:7897" });
  await client.getPlaybackState();

  assert.equal(requests.length, 1);
  const req = requests[0]!;
  assert.equal((req.headers as Record<string, string>)?.connection ?? (req.headers as Record<string, string>)?.Connection, "close");
  assert.equal((req.httpAgent as { keepAlive?: boolean } | undefined)?.keepAlive, false);
  assert.equal((req.httpsAgent as { keepAlive?: boolean } | undefined)?.keepAlive, false);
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

test("does not expose Spotify response bodies in errors or structured logs", async (t) => {
  const events: Record<string, unknown>[] = [];
  installSpotifyApiMock(t, () => axiosResponse({
    error: { message: "sensitive response payload" },
  }, 500));
  const client = await createAuthorizedClient({}, {
    logger: {
      error: (event) => { events.push(event); },
      info: (event) => { events.push(event); },
    },
  });

  await assert.rejects(client.searchTracks("query", true), (error: unknown) => (
    error instanceof UserVisibleError
    && error.code === "SPOTIFY_UPSTREAM_UNAVAILABLE"
    && error.message.includes("HTTP 500")
    && !error.message.includes("本机代理")
    && !error.message.includes("sensitive response payload")
  ));
  assert.equal(JSON.stringify(events).includes("sensitive response payload"), false);
});

test("caches playback, queue, and devices with independent TTLs and merges concurrent reads", async (t) => {
  let now = 0;
  const requests = { playback: 0, queue: 0, devices: 0 };
  installSpotifyApiMock(t, (config) => {
    if (config.url?.endsWith("/me/player/devices")) {
      requests.devices += 1;
      return axiosResponse({ devices: DEVICES });
    }
    if (config.url?.endsWith("/me/player/queue")) {
      requests.queue += 1;
      return axiosResponse(QUEUE);
    }
    if (config.url?.endsWith("/me/player")) {
      requests.playback += 1;
      return axiosResponse(PLAYBACK);
    }
    throw new Error(`unexpected Spotify request: ${config.url ?? "missing URL"}`);
  });

  const client = await createAuthorizedClient({}, { now: () => now });
  await Promise.all([
    client.getPlaybackState(),
    client.getPlaybackState(),
    client.getQueue(),
    client.getQueue(),
    client.getDevices(),
    client.getDevices(),
  ]);
  assert.deepEqual(requests, { playback: 1, queue: 1, devices: 1 });
  assert.equal(client.getSyncState().status, "fresh");

  now = 4_999;
  await Promise.all([client.getPlaybackState(), client.getQueue(), client.getDevices()]);
  assert.deepEqual(requests, { playback: 1, queue: 1, devices: 1 });

  now = 5_000;
  await client.getPlaybackState();
  assert.deepEqual(requests, { playback: 2, queue: 1, devices: 1 });

  now = 15_000;
  await client.getQueue();
  assert.deepEqual(requests, { playback: 2, queue: 2, devices: 1 });

  now = 60_000;
  await client.getDevices();
  assert.deepEqual(requests, { playback: 2, queue: 2, devices: 2 });
  assert.deepEqual(client.getSyncState().staleResources, ["playback", "queue"]);
});

test("returns stale cached reads after one transport failure without declaring a full outage", async (t) => {
  let now = 0;
  let fail = false;
  let requests = 0;
  const retryDelays: number[] = [];
  installSpotifyApiMock(t, (config) => {
    assert.ok(config.url?.endsWith("/me/player"));
    requests += 1;
    if (fail) throw Object.assign(new Error("socket reset with secret payload"), { code: "ECONNRESET" });
    return axiosResponse(PLAYBACK);
  });

  const events: Record<string, unknown>[] = [];
  const client = await createAuthorizedClient({}, {
    now: () => now,
    random: () => 0.5,
    sleep: async (milliseconds) => { retryDelays.push(milliseconds); },
    logger: {
      error: (event) => { events.push(event); },
      info: (event) => { events.push(event); },
    },
  });
  assert.deepEqual(await client.getPlaybackState(), PLAYBACK);

  now = 5_001;
  fail = true;
  assert.deepEqual(await client.getPlaybackState(), PLAYBACK);
  assert.equal(requests, 3);
  assert.deepEqual(retryDelays, [500]);
  assert.deepEqual(client.getSyncState(), {
    status: "stale",
    lastSuccessfulAt: new Date(0).toISOString(),
    resourceLastSuccessfulAt: {
      playback: new Date(0).toISOString(),
      queue: null,
      devices: null,
    },
    nextCheckAt: null,
    nextRetryAt: null,
    consecutiveFailures: 1,
    staleResources: ["playback", "queue", "devices"],
  });
  assert.equal(events[0]?.eventCode, "SPOTIFY_NETWORK_FAILURE");
  assert.equal(JSON.stringify(events).includes("secret payload"), false);
});

test("keeps sub-two-minute transport flaps in one recovered failure series", () => {
  let now = 0;
  const events: Record<string, unknown>[] = [];
  const resilience = new SpotifyReadResilience({
    now: () => now,
    logger: {
      error: (event) => { events.push(event); },
      info: (event) => { events.push(event); },
    },
  });
  const permit = { halfOpenProbe: false, connectivityRecoveryProbe: false };
  const fail = (): void => {
    resilience.recordTransportFailure(permit, {
      method: "GET",
      endpoint: "/me/player",
      errorCode: "ECONNRESET",
    });
  };
  const succeed = (): void => { resilience.recordTransportResponse(permit); };

  fail();
  now = 1_000;
  succeed();
  assert.equal(resilience.getSyncState().consecutiveFailures, 0);
  assert.deepEqual(events.map((event) => event.eventCode), ["SPOTIFY_NETWORK_FAILURE"]);

  now = 10_000;
  succeed();
  assert.deepEqual(events.map((event) => event.eventCode), [
    "SPOTIFY_NETWORK_FAILURE",
    "SPOTIFY_NETWORK_RECOVERED",
  ]);

  now = 20_000;
  fail();
  now = 30_000;
  succeed();
  now = 70_000;
  fail();
  now = 80_000;
  succeed();
  now = 130_000;
  fail();
  now = 140_000;
  succeed();

  const networkEvents = events.filter((event) =>
    typeof event.eventCode === "string" && event.eventCode.startsWith("SPOTIFY_NETWORK_"),
  );
  assert.deepEqual(networkEvents.map((event) => event.eventCode), [
    "SPOTIFY_NETWORK_FAILURE",
    "SPOTIFY_NETWORK_RECOVERED",
    "SPOTIFY_NETWORK_FAILURE_SUMMARY",
    "SPOTIFY_NETWORK_FAILURE_SUMMARY",
  ]);
  assert.deepEqual(networkEvents[1], {
    timestamp: new Date(10_000).toISOString(),
    eventCode: "SPOTIFY_NETWORK_RECOVERED",
    outageDurationMs: 10_000,
    totalFailures: 1,
  });
  assert.equal(networkEvents.filter((event) => event.eventCode === "SPOTIFY_NETWORK_FAILURE").length, 1);
  assert.equal(networkEvents.filter((event) => event.eventCode === "SPOTIFY_NETWORK_RECOVERED").length, 1);
  assert.deepEqual(networkEvents.slice(2).map((event) => event.totalFailures), [3, 4]);
});

test("silently closes a failure series after two quiet minutes", () => {
  let now = 0;
  const events: Record<string, unknown>[] = [];
  const resilience = new SpotifyReadResilience({
    now: () => now,
    logger: {
      error: (event) => { events.push(event); },
      info: (event) => { events.push(event); },
    },
  });
  const permit = { halfOpenProbe: false, connectivityRecoveryProbe: false };
  const fail = (): void => {
    resilience.recordTransportFailure(permit, {
      method: "GET",
      endpoint: "/me/player",
      errorCode: "ECONNRESET",
    });
  };
  const succeed = (): void => { resilience.recordTransportResponse(permit); };

  fail();
  now = 10_000;
  succeed();
  now = 119_999;
  succeed();
  now = 120_000;
  succeed();

  now = 120_001;
  fail();
  now = 130_001;
  succeed();

  const networkEvents = events.filter((event) =>
    typeof event.eventCode === "string" && event.eventCode.startsWith("SPOTIFY_NETWORK_"),
  );
  assert.deepEqual(networkEvents.map((event) => event.eventCode), [
    "SPOTIFY_NETWORK_FAILURE",
    "SPOTIFY_NETWORK_RECOVERED",
    "SPOTIFY_NETWORK_FAILURE",
    "SPOTIFY_NETWORK_RECOVERED",
  ]);
});

test("keeps reporting one aggregate for each sixty seconds of a long transport failure", () => {
  let now = 0;
  const events: Record<string, unknown>[] = [];
  const resilience = new SpotifyReadResilience({
    now: () => now,
    logger: {
      error: (event) => { events.push(event); },
      info: (event) => { events.push(event); },
    },
  });
  const permit = { halfOpenProbe: false, connectivityRecoveryProbe: false };
  const fail = (): void => {
    resilience.recordTransportFailure(permit, {
      method: "GET",
      endpoint: "/me/player",
      errorCode: "ETIMEDOUT",
    });
  };

  fail();
  now = 59_999;
  fail();
  now = 60_000;
  fail();
  now = 119_999;
  fail();
  now = 120_000;
  fail();

  const networkEvents = events.filter((event) =>
    typeof event.eventCode === "string" && event.eventCode.startsWith("SPOTIFY_NETWORK_"),
  );
  assert.deepEqual(networkEvents.map((event) => event.eventCode), [
    "SPOTIFY_NETWORK_FAILURE",
    "SPOTIFY_NETWORK_FAILURE_SUMMARY",
    "SPOTIFY_NETWORK_FAILURE_SUMMARY",
  ]);
  assert.deepEqual(networkEvents.slice(1).map((event) => ({
    failuresSinceLastReport: event.failuresSinceLastReport,
    totalFailures: event.totalFailures,
  })), [
    { failuresSinceLastReport: 2, totalFailures: 3 },
    { failuresSinceLastReport: 2, totalFailures: 5 },
  ]);
});

test("keeps ten minutes of observed direct-connect flap intervals below fifteen log events", () => {
  let now = 0;
  const events: Record<string, unknown>[] = [];
  const resilience = new SpotifyReadResilience({
    now: () => now,
    logger: {
      error: (event) => { events.push(event); },
      info: (event) => { events.push(event); },
    },
  });
  const permit = { halfOpenProbe: false, connectivityRecoveryProbe: false };
  const fail = (): void => {
    resilience.recordTransportFailure(permit, {
      method: "GET",
      endpoint: "/me/player",
      errorCode: "ECONNRESET",
    });
  };

  // Fourteen observed failures spanning ten minutes, with gaps from 14.5 to
  // 85 seconds. Two incidents model three already-permitted parallel reads,
  // which open the circuit once each before the successful response arrives.
  const failureTimes = [
    0, 14_500, 36_500, 71_500, 119_500, 180_500, 265_500,
    283_500, 356_500, 385_500, 441_500, 482_500, 549_500, 582_500,
  ];
  failureTimes.forEach((failureAt, index) => {
    now = failureAt;
    const parallelFailures = index === 0 || index === 6 ? 3 : 1;
    for (let attempt = 0; attempt < parallelFailures; attempt += 1) fail();
    now = failureAt + 10_000;
    resilience.recordTransportResponse(permit);
  });

  const relevantEvents = events.filter((event) =>
    typeof event.eventCode === "string" && /^(?:SPOTIFY_NETWORK_|SPOTIFY_CIRCUIT_OPEN$)/.test(event.eventCode),
  );
  assert.ok(relevantEvents.length <= 15, `expected at most 15 events, received ${relevantEvents.length}`);
  assert.equal(relevantEvents.filter((event) => event.eventCode === "SPOTIFY_NETWORK_FAILURE").length, 1);
  assert.equal(relevantEvents.filter((event) => event.eventCode === "SPOTIFY_NETWORK_RECOVERED").length, 1);
  assert.equal(relevantEvents.filter((event) => event.eventCode === "SPOTIFY_CIRCUIT_OPEN").length, 2);
});

test("bounds API, TCP, and structured-log activity during a ten-minute outage", async (t) => {
  let now = 0;
  let outage = false;
  let requests = 0;
  const events: Record<string, unknown>[] = [];
  const scheduled: Array<{
    dueAt: number;
    callback: () => void;
    cancelled: boolean;
  }> = [];
  const metrics = new SpotifyRuntimeMetrics(() => now);
  const logger = {
    error: (event: Record<string, unknown>) => { events.push(event); },
    info: (event: Record<string, unknown>) => { events.push(event); },
  };
  const monitor = new ConnectivityMonitor({
    now: () => now,
    metrics,
    logger,
    check: async () => false,
    schedule: (callback, milliseconds) => {
      const handle = { dueAt: now + milliseconds, callback, cancelled: false };
      scheduled.push(handle);
      return handle;
    },
    cancel: (handle) => { (handle as { cancelled: boolean }).cancelled = true; },
  });
  const runDueChecks = async (): Promise<void> => {
    while (true) {
      const next = scheduled
        .filter((task) => !task.cancelled && task.dueAt <= now)
        .sort((left, right) => left.dueAt - right.dueAt)[0];
      if (!next) return;
      next.cancelled = true;
      next.callback();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };
  installSpotifyApiMock(t, () => {
    requests += 1;
    if (outage) throw Object.assign(new Error("proxy unavailable"), { code: "ECONNREFUSED" });
    return axiosResponse(PLAYBACK);
  });

  const client = await createAuthorizedClient({}, {
    now: () => now,
    random: () => 0,
    sleep: async () => undefined,
    logger,
    metrics,
    connectivityMonitor: monitor,
  });
  assert.deepEqual(await client.getPlaybackState(), PLAYBACK);

  outage = true;
  for (now = 5_000; now <= 600_000; now += 5_000) {
    await runDueChecks();
    assert.deepEqual(await client.getPlaybackState(), PLAYBACK);
    await runDueChecks();
  }

  assert.ok(requests <= 12, `expected at most 12 upstream calls, received ${requests}`);
  assert.ok(events.length <= 15, `expected at most 15 log events, received ${events.length}`);
  assert.ok(metrics.view().connectivityChecks > 0);
  assert.ok(metrics.view().connectivityChecks <= 120);
  assert.equal(client.getSyncState().status, "offline");
});

test("serves stale cache and backs off when a reachable proxy returns HTTP 503", async (t) => {
  let now = 0;
  let unavailable = false;
  let requests = 0;
  const monitor = new PassiveConnectivityMonitor(() => now + 5_000);
  installSpotifyApiMock(t, () => {
    requests += 1;
    return unavailable
      ? axiosResponse({ error: { message: "upstream unavailable" } }, 503)
      : axiosResponse(PLAYBACK);
  });
  const client = await createAuthorizedClient({}, {
    now: () => now,
    random: () => 0,
    sleep: async () => undefined,
    connectivityMonitor: monitor,
    logger: { error: () => undefined, info: () => undefined },
  });
  assert.deepEqual(await client.getPlaybackState(), PLAYBACK);

  unavailable = true;
  for (now = 5_000; now <= 600_000; now += 5_000) {
    assert.deepEqual(await client.getPlaybackState(), PLAYBACK);
  }

  assert.ok(requests <= 12, `expected at most 12 upstream calls, received ${requests}`);
  assert.equal(client.getSyncState().status, "offline");
  assert.equal(monitor.restoresOffered, 0);
});

test("opens one global half-open probe and advances circuit backoff through recovery", async (t) => {
  let now = 0;
  let requests = 0;
  let mode: "fail" | "pending-fail" | "success" = "fail";
  let rejectProbe: ((reason: Error) => void) | undefined;
  const events: Record<string, unknown>[] = [];
  installSpotifyApiMock(t, () => {
    requests += 1;
    if (mode === "success") {
      return axiosResponse({ tracks: { items: [TRACK] } });
    }
    if (mode === "pending-fail") {
      return new Promise<AxiosResponse>((_resolve, reject) => { rejectProbe = reject; });
    }
    throw Object.assign(new Error("socket reset"), { code: "ECONNRESET" });
  });

  const client = await createAuthorizedClient({}, {
    now: () => now,
    random: () => 0,
    sleep: async () => undefined,
    logger: {
      error: (event) => { events.push(event); },
      info: (event) => { events.push(event); },
    },
  });

  await assert.rejects(client.searchTracks("first", true), hasCode("SPOTIFY_NETWORK"));
  await assert.rejects(client.searchTracks("second", true), hasCode("SPOTIFY_NETWORK"));
  assert.equal(requests, 4);
  assert.equal(client.getSyncState().nextRetryAt, null);

  await assert.rejects(client.searchTracks("third", true), hasCode("SPOTIFY_NETWORK"));
  assert.equal(requests, 6);
  assert.equal(client.getSyncState().nextRetryAt, new Date(30_000).toISOString());

  await assert.rejects(client.searchTracks("blocked", true), hasCode("SPOTIFY_NETWORK"));
  assert.equal(requests, 6);

  now = 30_000;
  mode = "pending-fail";
  const probe = client.searchTracks("probe", true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const competing = client.searchTracks("competing", true);
  await assert.rejects(competing, hasCode("SPOTIFY_NETWORK"));
  assert.equal(requests, 7);
  assert.ok(rejectProbe);
  rejectProbe(new Error("probe failed"));
  await assert.rejects(probe, hasCode("SPOTIFY_NETWORK"));
  assert.equal(client.getSyncState().nextRetryAt, new Date(90_000).toISOString());

  mode = "fail";
  now = 90_000;
  await assert.rejects(client.searchTracks("probe two", true), hasCode("SPOTIFY_NETWORK"));
  assert.equal(client.getSyncState().nextRetryAt, new Date(210_000).toISOString());

  now = 210_000;
  await assert.rejects(client.searchTracks("probe three", true), hasCode("SPOTIFY_NETWORK"));
  assert.equal(client.getSyncState().nextRetryAt, new Date(510_000).toISOString());

  now = 510_000;
  mode = "success";
  assert.deepEqual(await client.searchTracks("recovered", true), [TRACK]);
  assert.equal(client.getSyncState().consecutiveFailures, 0);
  assert.equal(client.getSyncState().nextRetryAt, null);
  assert.ok(events.some((event) => event.eventCode === "SPOTIFY_NETWORK_FAILURE_SUMMARY"));
  assert.equal(events.at(-1)?.eventCode, "SPOTIFY_NETWORK_RECOVERED");
});

test("honors Retry-After globally and serves stale cache without more upstream calls", async (t) => {
  let now = 0;
  let requests = 0;
  let rateLimited = false;
  installSpotifyApiMock(t, (config) => {
    assert.ok(config.url?.endsWith("/me/player"));
    requests += 1;
    return rateLimited
      ? axiosResponse({ error: { message: "too many requests" } }, 429, { "retry-after": "42" })
      : axiosResponse(PLAYBACK);
  });

  const client = await createAuthorizedClient({}, {
    now: () => now,
    sleep: async () => undefined,
    logger: { error: () => undefined, info: () => undefined },
  });
  assert.deepEqual(await client.getPlaybackState(), PLAYBACK);

  now = 5_001;
  rateLimited = true;
  assert.deepEqual(await client.getPlaybackState(), PLAYBACK);
  assert.equal(requests, 2);
  assert.deepEqual(client.getSyncState(), {
    status: "rate_limited",
    lastSuccessfulAt: new Date(0).toISOString(),
    resourceLastSuccessfulAt: {
      playback: new Date(0).toISOString(),
      queue: null,
      devices: null,
    },
    nextCheckAt: null,
    nextRetryAt: new Date(47_001).toISOString(),
    consecutiveFailures: 0,
    staleResources: ["playback", "queue", "devices"],
  });

  await assert.rejects(client.getQueue(), hasCode("SPOTIFY_RATE_LIMITED"));
  now = 47_000;
  assert.deepEqual(await client.getPlaybackState(), PLAYBACK);
  assert.equal(requests, 2);

  now = 47_001;
  rateLimited = false;
  assert.deepEqual(await client.getPlaybackState(), PLAYBACK);
  assert.equal(requests, 3);
  assert.notEqual(client.getSyncState().status, "rate_limited");
});

test("applies Retry-After to token refreshes without starting connectivity checks", async (t) => {
  let now = 0;
  let tokenRequests = 0;
  const metrics = new SpotifyRuntimeMetrics(() => now);
  const monitor = new PassiveConnectivityMonitor(() => now + 5_000);
  const target = axios as unknown as {
    post<T>(url: string, body: string, config: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  };
  t.mock.method(target, "post", async () => {
    tokenRequests += 1;
    return axiosResponse({ error: "rate limited" }, 429, { "retry-after": "42" });
  });
  const client = await createAuthorizedClient({}, {
    now: () => now,
    metrics,
    connectivityMonitor: monitor,
    logger: { error: () => undefined, info: () => undefined },
  }, { expiresAt: 0 });

  await assert.rejects(client.getPlaybackState(), hasCode("SPOTIFY_RATE_LIMITED"));
  await assert.rejects(client.getQueue(), hasCode("SPOTIFY_RATE_LIMITED"));

  assert.equal(tokenRequests, 1);
  assert.equal(metrics.view().apiAttempts, 1);
  assert.equal(metrics.view().circuitRejections, 0);
  assert.equal(monitor.starts, 0);
  assert.equal(client.getSyncState().nextRetryAt, new Date(42_000).toISOString());
});

test("backs off repeated token-endpoint 502 responses and counts every attempt", async (t) => {
  let now = 0;
  let tokenRequests = 0;
  const events: Record<string, unknown>[] = [];
  const metrics = new SpotifyRuntimeMetrics(() => now);
  const monitor = new PassiveConnectivityMonitor(() => now + 5_000);
  const target = axios as unknown as {
    post<T>(url: string, body: string, config: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  };
  t.mock.method(target, "post", async () => {
    tokenRequests += 1;
    return axiosResponse({ error: "bad gateway" }, 502);
  });
  const client = await createAuthorizedClient({}, {
    now: () => now,
    metrics,
    connectivityMonitor: monitor,
    logger: {
      error: (event) => { events.push(event); },
      info: (event) => { events.push(event); },
    },
  }, { expiresAt: 0 });

  for (now = 0; now <= 15_000; now += 5_000) {
    await assert.rejects(client.getPlaybackState(), (error: unknown) => error instanceof UserVisibleError);
  }

  assert.equal(tokenRequests, 3);
  assert.equal(metrics.view().apiAttempts, 3);
  assert.equal(client.getSyncState().status, "offline");
  assert.equal(monitor.starts, 1);
  assert.ok(events.length <= 3);
});

test("releases a half-open permit when token refresh is rejected", async (t) => {
  let now = 0;
  let apiRequests = 0;
  let tokenRequests = 0;
  installSpotifyApiMock(t, () => {
    apiRequests += 1;
    throw Object.assign(new Error("proxy unavailable"), { code: "ECONNRESET" });
  });
  const target = axios as unknown as {
    post<T>(url: string, body: string, config: AxiosRequestConfig): Promise<AxiosResponse<T>>;
  };
  t.mock.method(target, "post", async () => {
    tokenRequests += 1;
    return axiosResponse({ error: "invalid refresh token" }, 400);
  });
  const client = await createAuthorizedClient({}, {
    now: () => now,
    random: () => 0,
    sleep: async () => undefined,
    logger: { error: () => undefined, info: () => undefined },
    connectivityMonitor: new PassiveConnectivityMonitor(() => now + 5_000),
  }, { expiresAt: 120_000 });

  await assert.rejects(client.searchTracks("one", true), hasCode("SPOTIFY_NETWORK"));
  await assert.rejects(client.searchTracks("two", true), hasCode("SPOTIFY_NETWORK"));
  await assert.rejects(client.searchTracks("three", true), hasCode("SPOTIFY_NETWORK"));
  assert.equal(apiRequests, 6);

  now = 100_000;
  await assert.rejects(client.searchTracks("half open", true), hasCode("SPOTIFY_AUTH_FAILED"));
  await assert.rejects(client.searchTracks("after rejection", true), hasCode("SPOTIFY_NOT_AUTHORIZED"));

  assert.equal(tokenRequests, 1);
  assert.equal(client.getSyncState().nextRetryAt, null);
  assert.equal(client.getSyncState().consecutiveFailures, 0);
});

test("invalidates only the resources affected by successful mutations", async (t) => {
  const reads = { playback: 0, queue: 0, devices: 0 };
  installSpotifyApiMock(t, (config) => {
    if (config.method === "GET" && config.url?.endsWith("/me/player/devices")) {
      reads.devices += 1;
      return axiosResponse({ devices: DEVICES });
    }
    if (config.method === "GET" && config.url?.endsWith("/me/player/queue")) {
      reads.queue += 1;
      return axiosResponse(QUEUE);
    }
    if (config.method === "GET" && config.url?.endsWith("/me/player")) {
      reads.playback += 1;
      return axiosResponse(PLAYBACK);
    }
    return axiosResponse(undefined, 204);
  });

  const client = await createAuthorizedClient();
  await Promise.all([client.getPlaybackState(), client.getQueue(), client.getDevices()]);
  await client.addToQueue(TRACK);
  await Promise.all([client.getPlaybackState(), client.getQueue(), client.getDevices()]);
  assert.deepEqual(reads, { playback: 1, queue: 2, devices: 1 });

  await client.selectDevice("phone-id");
  await Promise.all([client.getPlaybackState(), client.getQueue(), client.getDevices()]);
  assert.deepEqual(reads, { playback: 2, queue: 2, devices: 2 });
});

async function createAuthorizedClient(
  overrides: Partial<AppConfig["spotify"]> = {},
  options: SpotifyClientOptions = {},
  tokenOverrides: Partial<StoredSpotifyToken> = {},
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
    ...tokenOverrides,
  };
  const tokenStore = {
    load: async () => storedToken,
    save: async () => undefined,
  } as unknown as SpotifyTokenStore;
  const client = new SpotifyClient(config, tokenStore, options);
  await client.initialize();
  return client;
}

class PassiveConnectivityMonitor implements ConnectivityMonitorLike {
  starts = 0;
  stops = 0;
  restoresOffered = 0;
  private active = false;

  constructor(private readonly nextCheckAt: () => number) {}

  start(_onRestored: () => void): void {
    if (this.active) return;
    this.active = true;
    this.starts += 1;
  }

  stop(): void {
    this.active = false;
    this.stops += 1;
  }

  getNextCheckAt(): number | null {
    return this.active ? this.nextCheckAt() : null;
  }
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

function axiosResponse<T>(
  data: T,
  status = 200,
  headers: Record<string, string> = {},
): AxiosResponse<T> {
  return {
    data,
    status,
    statusText: status === 204 ? "No Content" : "OK",
    headers,
    config: {},
  } as AxiosResponse<T>;
}

function hasCode(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof UserVisibleError && error.code === code;
}
