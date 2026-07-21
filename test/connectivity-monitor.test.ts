import assert from "node:assert/strict";
import test from "node:test";

import {
  ConnectivityMonitor,
  type ConnectivityMonitorLike,
} from "../src/connectivity-monitor.js";
import { SpotifyReadResilience } from "../src/spotify-read-resilience.js";
import { SpotifyRuntimeMetrics } from "../src/runtime-metrics.js";

test("runs one connectivity timer chain and restores only after unreachable becomes reachable", async () => {
  let now = 0;
  const results = [true, false, true, true];
  const scheduled: Array<{ callback: () => void; cancelled: boolean }> = [];
  const events: Array<Record<string, unknown>> = [];
  let restored = 0;
  const metrics = new SpotifyRuntimeMetrics(() => now);
  const monitor = new ConnectivityMonitor({
    now: () => now,
    intervalMs: 5_000,
    check: async () => results.shift() ?? true,
    metrics,
    logger: {
      error: (event) => events.push(event),
      info: (event) => events.push(event),
    },
    schedule: (callback) => {
      const handle = { callback, cancelled: false };
      scheduled.push(handle);
      return handle;
    },
    cancel: (handle) => { (handle as { cancelled: boolean }).cancelled = true; },
  });

  monitor.start(() => { restored += 1; });
  monitor.start(() => { restored += 10; });
  assert.equal(scheduled.length, 1);

  for (const timestamp of [5_000, 10_000, 15_000]) {
    const task = scheduled.find((candidate) => !candidate.cancelled);
    assert.ok(task);
    task.cancelled = true;
    now = timestamp;
    task.callback();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  assert.equal(restored, 10);
  assert.equal(metrics.snapshot().connectivityChecksTotal, 3);
  assert.equal(metrics.snapshot().connectivityUnreachableTotal, 1);
  assert.equal(metrics.snapshot().connectivityRestoredTotal, 1);
  assert.deepEqual(events.map((event) => event.eventCode), [
    "SPOTIFY_CONNECTIVITY_UNREACHABLE",
    "SPOTIFY_CONNECTIVITY_RESTORED",
  ]);
  monitor.stop();
});

test("keeps the next safe local check visible while a TCP check is pending", async () => {
  let now = 0;
  let resolveCheck: ((reachable: boolean) => void) | undefined;
  const scheduled: Array<{ callback: () => void }> = [];
  const monitor = new ConnectivityMonitor({
    now: () => now,
    intervalMs: 5_000,
    check: () => new Promise<boolean>((resolve) => { resolveCheck = resolve; }),
    schedule: (callback) => {
      const handle = { callback };
      scheduled.push(handle);
      return handle;
    },
    cancel: () => undefined,
  });

  monitor.start(() => undefined);
  now = 5_000;
  scheduled[0]?.callback();
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(monitor.getNextCheckAt(), 10_000);
  assert.ok(resolveCheck);
  resolveCheck(false);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(monitor.getNextCheckAt(), 10_000);
  monitor.stop();
});

test("offers one early half-open request and never lets a rate limit bypass its gate", () => {
  let now = 0;
  const monitor = new FakeConnectivityMonitor(() => now + 5_000);
  const metrics = new SpotifyRuntimeMetrics(() => now);
  const resilience = new SpotifyReadResilience({
    now: () => now,
    metrics,
    connectivityMonitor: monitor,
    logger: { error: () => undefined, info: () => undefined },
  });

  for (let index = 0; index < 3; index += 1) {
    const permit = resilience.beforeRequest();
    resilience.recordTransportFailure(permit, { method: "GET", endpoint: "/me/player" });
  }
  assert.equal(monitor.starts, 1);
  assert.equal(resilience.getSyncState().nextCheckAt, new Date(5_000).toISOString());

  monitor.restore();
  const earlyProbe = resilience.beforeRequest();
  assert.equal(earlyProbe.halfOpenProbe, true);
  assert.equal(earlyProbe.connectivityRecoveryProbe, true);
  assert.throws(() => resilience.beforeRequest(), { name: "SpotifyRequestBlockedError" });
  resilience.recordTransportFailure(earlyProbe, { method: "GET", endpoint: "/me/player" });
  assert.equal(metrics.snapshot().connectivityEarlyProbesTotal, 1);

  resilience.recordRateLimit(42_000);
  monitor.restore();
  assert.throws(() => resilience.beforeRequest(), { name: "SpotifyRequestBlockedError" });
  assert.equal(monitor.stops, 1);

  now = 60_000;
  const afterRateLimit = resilience.beforeRequest();
  assert.equal(afterRateLimit.connectivityRecoveryProbe, false);
});

test("ignores late in-flight failures throughout Retry-After", () => {
  let now = 0;
  const monitor = new FakeConnectivityMonitor(() => now + 5_000);
  const metrics = new SpotifyRuntimeMetrics(() => now);
  const resilience = new SpotifyReadResilience({
    now: () => now,
    metrics,
    connectivityMonitor: monitor,
    logger: { error: () => undefined, info: () => undefined },
  });
  const permits = Array.from({ length: 4 }, () => resilience.beforeRequest());

  resilience.recordRateLimit(42_000);
  for (const permit of permits.slice(1)) {
    resilience.recordTransportFailure(permit, { method: "GET", endpoint: "/me/player" });
  }

  assert.equal(monitor.starts, 0);
  assert.equal(resilience.getSyncState().status, "rate_limited");
  assert.equal(resilience.getSyncState().consecutiveFailures, 0);
  assert.equal(metrics.view().circuitRejections, 0);
  assert.throws(() => resilience.beforeRequest(), { name: "SpotifyRequestBlockedError" });
  assert.equal(metrics.view().circuitRejections, 0);

  now = 42_000;
  const afterLimit = resilience.beforeRequest();
  resilience.recordTransportFailure(afterLimit, { method: "GET", endpoint: "/me/player" });
  for (let index = 0; index < 2; index += 1) {
    const permit = resilience.beforeRequest();
    resilience.recordTransportFailure(permit, { method: "GET", endpoint: "/me/player" });
  }
  assert.equal(resilience.getSyncState().consecutiveFailures, 3);
  assert.throws(() => resilience.beforeRequest(), { name: "SpotifyRequestBlockedError" });
  assert.equal(metrics.view().circuitRejections, 1);
});

test("tracks successful reads independently for each Spotify resource", async () => {
  let now = Date.UTC(2026, 6, 21, 6);
  const resilience = new SpotifyReadResilience({
    now: () => now,
    logger: { error: () => undefined, info: () => undefined },
  });

  await resilience.read("playback", async () => ({ isPlaying: true }));
  assert.deepEqual(resilience.getSyncState().resourceLastSuccessfulAt, {
    playback: new Date(now).toISOString(),
    queue: null,
    devices: null,
  });

  now += 1_000;
  await resilience.read("queue", async () => ({ items: [] }));
  assert.deepEqual(resilience.getSyncState().resourceLastSuccessfulAt, {
    playback: new Date(now - 1_000).toISOString(),
    queue: new Date(now).toISOString(),
    devices: null,
  });
});

class FakeConnectivityMonitor implements ConnectivityMonitorLike {
  starts = 0;
  stops = 0;
  private callback?: () => void;

  constructor(private readonly nextCheck: () => number) {}

  start(callback: () => void): void {
    this.starts += 1;
    this.callback = callback;
  }

  stop(): void {
    this.stops += 1;
    this.callback = undefined;
  }

  getNextCheckAt(): number | null {
    return this.callback ? this.nextCheck() : null;
  }

  restore(): void {
    this.callback?.();
  }
}
