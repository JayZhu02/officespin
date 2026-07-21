import { createConnection } from "node:net";

import type { SpotifyRuntimeMetrics } from "./runtime-metrics.js";
import type { EventStructuredLogger } from "./structured-logger.js";

export interface ConnectivityTarget {
  host: string;
  port: number;
}

export type ConnectivityCheck = () => Promise<boolean>;

export interface ConnectivityMonitorLike {
  start(onRestored: () => void): void;
  stop(): void;
  getNextCheckAt(): number | null;
}

export interface ConnectivityMonitorOptions {
  check: ConnectivityCheck;
  logger?: EventStructuredLogger;
  metrics?: SpotifyRuntimeMetrics;
  now?: () => number;
  intervalMs?: number;
  schedule?: (callback: () => void, milliseconds: number) => unknown;
  cancel?: (handle: unknown) => void;
}

interface UnreachableSeries {
  startedAt: number;
  total: number;
}

const DEFAULT_INTERVAL_MS = 5_000;
const DEFAULT_TCP_TIMEOUT_MS = 1_500;

/** One non-overlapping timer chain shared by all Spotify read resources. */
export class ConnectivityMonitor implements ConnectivityMonitorLike {
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly schedule: (callback: () => void, milliseconds: number) => unknown;
  private readonly cancel: (handle: unknown) => void;
  private active = false;
  private checking = false;
  private timer?: unknown;
  private nextCheckAt?: number;
  private lastReachable?: boolean;
  private observedUnreachable = false;
  private onRestored?: () => void;
  private unreachableSeries?: UnreachableSeries;

  constructor(private readonly options: ConnectivityMonitorOptions) {
    this.now = options.now ?? Date.now;
    this.intervalMs = positiveMilliseconds(options.intervalMs, DEFAULT_INTERVAL_MS);
    this.schedule = options.schedule ?? ((callback, milliseconds) => {
      const timer = setTimeout(callback, milliseconds);
      timer.unref();
      return timer;
    });
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
  }

  start(onRestored: () => void): void {
    this.onRestored = onRestored;
    if (this.active) return;
    this.active = true;
    this.scheduleNext();
  }

  stop(): void {
    this.active = false;
    if (this.timer !== undefined) this.cancel(this.timer);
    this.timer = undefined;
    this.nextCheckAt = undefined;
    this.lastReachable = undefined;
    this.observedUnreachable = false;
    this.unreachableSeries = undefined;
  }

  getNextCheckAt(): number | null {
    return this.active && this.nextCheckAt !== undefined ? this.nextCheckAt : null;
  }

  private scheduleNext(): void {
    if (!this.active || this.timer !== undefined || this.checking) return;
    this.nextCheckAt = this.now() + this.intervalMs;
    this.timer = this.schedule(() => {
      this.timer = undefined;
      // Keep a local wake-up visible while the asynchronous TCP check is in
      // flight. Otherwise clients can fall back to the much later API gate.
      this.nextCheckAt = this.now() + this.intervalMs;
      void this.runCheck();
    }, this.intervalMs);
  }

  private async runCheck(): Promise<void> {
    if (!this.active || this.checking) return;
    this.checking = true;
    this.options.metrics?.increment("connectivityChecksTotal");
    let reachable = false;
    try {
      reachable = await this.options.check();
    } catch {
      reachable = false;
    } finally {
      this.checking = false;
    }

    if (!this.active) return;
    const now = this.now();
    if (reachable) this.recordReachable(now);
    else this.recordUnreachable(now);
    this.scheduleNext();
  }

  private recordUnreachable(now: number): void {
    this.options.metrics?.increment("connectivityUnreachableTotal");
    this.observedUnreachable = true;
    this.lastReachable = false;
    const series = this.unreachableSeries;
    if (!series) {
      this.unreachableSeries = {
        startedAt: now,
        total: 1,
      };
      this.options.logger?.error({
        timestamp: iso(now),
        eventCode: "SPOTIFY_CONNECTIVITY_UNREACHABLE",
      });
      return;
    }

    series.total += 1;
  }

  private recordReachable(now: number): void {
    const restored = this.lastReachable === false && this.observedUnreachable;
    this.lastReachable = true;
    if (!restored) return;

    const series = this.unreachableSeries;
    this.options.metrics?.increment("connectivityRestoredTotal");
    this.options.logger?.info({
      timestamp: iso(now),
      eventCode: "SPOTIFY_CONNECTIVITY_RESTORED",
      outageDurationMs: series ? Math.max(0, now - series.startedAt) : 0,
      totalUnreachableChecks: series?.total ?? 1,
    });
    this.unreachableSeries = undefined;
    this.observedUnreachable = false;
    this.onRestored?.();
  }
}

export function connectivityTarget(proxyUrl: string | undefined): ConnectivityTarget {
  if (!proxyUrl) return { host: "api.spotify.com", port: 443 };
  const url = new URL(proxyUrl);
  const fallbackPort = url.protocol === "https:" ? 443 : 80;
  const parsedPort = url.port ? Number(url.port) : fallbackPort;
  return {
    host: url.hostname,
    port: Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65_535
      ? parsedPort
      : fallbackPort,
  };
}

export function createTcpConnectivityCheck(
  target: ConnectivityTarget,
  timeoutMs = DEFAULT_TCP_TIMEOUT_MS,
): ConnectivityCheck {
  const boundedTimeout = positiveMilliseconds(timeoutMs, DEFAULT_TCP_TIMEOUT_MS);
  return () => new Promise<boolean>((resolve) => {
    let settled = false;
    const socket = createConnection({ host: target.host, port: target.port });
    const finish = (reachable: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(boundedTimeout);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function positiveMilliseconds(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : fallback;
}

function iso(milliseconds: number): string {
  return new Date(milliseconds).toISOString();
}
