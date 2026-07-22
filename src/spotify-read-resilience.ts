import { UserVisibleError } from "./errors.js";
import type {
  ResourceLastSuccessfulAt,
  SyncState,
} from "./control-api.js";
import type { ConnectivityMonitorLike } from "./connectivity-monitor.js";
import { SpotifyRuntimeMetrics } from "./runtime-metrics.js";
import type { EventStructuredLogger, StructuredLogInput } from "./structured-logger.js";

export const SPOTIFY_READ_RESOURCES = ["playback", "queue", "devices"] as const;

export type SpotifyReadResource = (typeof SPOTIFY_READ_RESOURCES)[number];
export type SpotifySyncStatus = "fresh" | "stale" | "rate_limited" | "offline";
export type { SyncState } from "./control-api.js";
export type SpotifyLogEvent = StructuredLogInput;
export type SpotifyStructuredLogger = Pick<EventStructuredLogger, "error" | "info">;

export interface SpotifyResilienceOptions {
  now?: () => number;
  logger?: SpotifyStructuredLogger;
  metrics?: SpotifyRuntimeMetrics;
  connectivityMonitor?: ConnectivityMonitorLike;
}

export interface SpotifyRequestPermit {
  readonly halfOpenProbe: boolean;
  readonly connectivityRecoveryProbe: boolean;
}

export class SpotifyRequestBlockedError extends Error {
  constructor(
    public readonly reason: "rate_limited" | "offline",
    public readonly retryAt: number,
  ) {
    super(`Spotify request blocked: ${reason}`);
    this.name = "SpotifyRequestBlockedError";
  }
}

interface CacheEntry {
  value: unknown;
  fetchedAt: number;
  invalidated: boolean;
}

interface FailureSeries {
  startedAt: number;
  lastFailureAt: number;
  lastLoggedAt: number;
  total: number;
  pending: number;
  recoveryLogged: boolean;
}

const CACHE_TTL_MS: Readonly<Record<SpotifyReadResource, number>> = {
  playback: 5_000,
  queue: 15_000,
  devices: 60_000,
};
const CIRCUIT_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const FAILURE_SUMMARY_INTERVAL_MS = 60_000;
const RECOVERY_LOG_STABILITY_MS = 10_000;
const FAILURE_SERIES_QUIET_CLOSE_MS = 120_000;

/**
 * Coordinates Spotify reads and transport availability for the whole process.
 * The cache is deliberately in-memory: a restart never invents player state.
 */
export class SpotifyReadResilience {
  private readonly now: () => number;
  private readonly logger: SpotifyStructuredLogger;
  private readonly metrics: SpotifyRuntimeMetrics;
  private readonly connectivityMonitor?: ConnectivityMonitorLike;
  private readonly cache = new Map<SpotifyReadResource, CacheEntry>();
  private readonly inFlight = new Map<SpotifyReadResource, Promise<unknown>>();
  private readonly generations = new Map<SpotifyReadResource, number>();
  private readonly explicitlyStale = new Set<SpotifyReadResource>(SPOTIFY_READ_RESOURCES);
  private readonly resourceLastSuccessfulAt: ResourceLastSuccessfulAt = {
    playback: null,
    queue: null,
    devices: null,
  };
  private lastSuccessfulAt?: number;
  private rateLimitedUntil?: number;
  private circuitOpenUntil?: number;
  private circuitBackoffIndex = -1;
  private halfOpenProbeInFlight = false;
  private consecutiveFailures = 0;
  private failureSeries?: FailureSeries;
  private connectivityRecoveryProbeAvailable = false;

  constructor(options: SpotifyResilienceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? {
      error: (event) => console.error(JSON.stringify(event)),
      info: (event) => console.info(JSON.stringify(event)),
    };
    this.metrics = options.metrics ?? new SpotifyRuntimeMetrics(this.now);
    this.connectivityMonitor = options.connectivityMonitor;
  }

  async read<T>(resource: SpotifyReadResource, loader: () => Promise<T>): Promise<T> {
    const now = this.now();
    const cached = this.cache.get(resource);
    if (cached && !cached.invalidated && now - cached.fetchedAt < CACHE_TTL_MS[resource]) {
      this.metrics.increment("cacheHitsTotal");
      return cached.value as T;
    }
    this.metrics.increment("cacheMissesTotal");

    const current = this.inFlight.get(resource);
    if (current) {
      this.metrics.increment("coalescedReadsTotal");
      return current as Promise<T>;
    }

    const request = this.load(resource, this.generations.get(resource) ?? 0, loader);
    this.inFlight.set(resource, request);
    try {
      return await request;
    } finally {
      if (this.inFlight.get(resource) === request) this.inFlight.delete(resource);
    }
  }

  invalidate(...resources: SpotifyReadResource[]): void {
    const targets = resources.length > 0 ? resources : SPOTIFY_READ_RESOURCES;
    for (const resource of targets) {
      const cached = this.cache.get(resource);
      if (cached) cached.invalidated = true;
      this.generations.set(resource, (this.generations.get(resource) ?? 0) + 1);
      this.explicitlyStale.add(resource);
    }
  }

  beforeRequest(): SpotifyRequestPermit {
    const now = this.now();
    if (this.rateLimitedUntil !== undefined) {
      if (now < this.rateLimitedUntil) {
        this.recordBlockedRequest("rate_limited");
        throw new SpotifyRequestBlockedError("rate_limited", this.rateLimitedUntil);
      }
      this.rateLimitedUntil = undefined;
    }

    if (this.circuitOpenUntil === undefined) {
      this.metrics.increment("requestPermitsTotal");
      return { halfOpenProbe: false, connectivityRecoveryProbe: false };
    }

    const connectivityRecoveryProbe = this.connectivityRecoveryProbeAvailable;
    if ((now < this.circuitOpenUntil && !connectivityRecoveryProbe) || this.halfOpenProbeInFlight) {
      this.recordBlockedRequest("offline");
      throw new SpotifyRequestBlockedError("offline", this.circuitOpenUntil);
    }

    this.connectivityRecoveryProbeAvailable = false;
    this.halfOpenProbeInFlight = true;
    this.metrics.increment("requestPermitsTotal");
    this.metrics.increment("halfOpenProbesTotal");
    if (connectivityRecoveryProbe) this.metrics.increment("connectivityEarlyProbesTotal");
    return { halfOpenProbe: true, connectivityRecoveryProbe };
  }

  recordTransportFailure(
    permit: SpotifyRequestPermit,
    context: {
      method: string;
      endpoint: string;
      errorCode?: string;
      countsTowardCircuit?: boolean;
    },
  ): void {
    const now = this.now();
    if (this.rateLimitedUntil !== undefined && now < this.rateLimitedUntil) {
      // Ignore late results from requests that were already in flight when a
      // peer established Retry-After. The rate-limit gate owns this window.
      if (permit.halfOpenProbe) this.halfOpenProbeInFlight = false;
      this.metrics.increment("transportFailuresTotal");
      return;
    }
    const countsTowardCircuit = context.countsTowardCircuit !== false;
    if (countsTowardCircuit) this.consecutiveFailures += 1;
    this.metrics.increment("transportFailuresTotal");
    this.logTransportFailure(now, context);
    if (!countsTowardCircuit) return;

    // Retries are attempts within one logical read. Count only the exhausted
    // read toward the circuit so one two-attempt request cannot almost open a
    // global breaker by itself.
    if (permit.halfOpenProbe) {
      this.halfOpenProbeInFlight = false;
      this.openCircuit(now, Math.min(this.circuitBackoffIndex + 1, CIRCUIT_BACKOFF_MS.length - 1));
      return;
    }

    if (
      this.circuitOpenUntil === undefined
      && this.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD
    ) {
      this.openCircuit(now, 0);
    }
  }

  recordTransportResponse(_permit: SpotifyRequestPermit): void {
    const now = this.now();
    this.updateFailureSeriesAfterSuccess(now);
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = undefined;
    this.circuitBackoffIndex = -1;
    this.halfOpenProbeInFlight = false;
    this.connectivityRecoveryProbeAvailable = false;
    this.connectivityMonitor?.stop();
  }

  recordRequestSuccess(): void {
    this.lastSuccessfulAt = this.now();
  }

  recordRateLimit(retryAfterMilliseconds: number): void {
    const now = this.now();
    const boundedDelay = Math.max(0, Math.trunc(retryAfterMilliseconds));
    const retryAt = now + boundedDelay;
    this.rateLimitedUntil = Math.max(this.rateLimitedUntil ?? 0, retryAt);
    this.metrics.increment("rateLimitsTotal");
    this.connectivityRecoveryProbeAvailable = false;
    this.connectivityMonitor?.stop();
    this.logger.error({
      timestamp: iso(now),
      eventCode: "SPOTIFY_RATE_LIMITED",
      retryAfterMs: boundedDelay,
      nextRetryAt: iso(this.rateLimitedUntil),
    });
  }

  getSyncState(): SyncState {
    const now = this.now();
    const staleResources = SPOTIFY_READ_RESOURCES.filter((resource) => {
      if (this.explicitlyStale.has(resource)) return true;
      const cached = this.cache.get(resource);
      return !cached || cached.invalidated || now - cached.fetchedAt >= CACHE_TTL_MS[resource];
    });
    const rateLimited = this.rateLimitedUntil !== undefined && now < this.rateLimitedUntil;
    // A single exhausted read can still be served from a stale cache. Treat it
    // as stale until the circuit actually opens so one transient upstream 5xx
    // does not masquerade as a full proxy/network outage.
    const offline = this.circuitOpenUntil !== undefined;
    const status: SpotifySyncStatus = rateLimited
      ? "rate_limited"
      : offline
        ? "offline"
        : staleResources.length > 0
          ? "stale"
          : "fresh";
    const retryAt = rateLimited
      ? this.rateLimitedUntil
      : this.connectivityRecoveryProbeAvailable
        ? now
        : this.circuitOpenUntil;
    const nextCheckAt = rateLimited ? null : this.connectivityMonitor?.getNextCheckAt() ?? null;

    return {
      status,
      lastSuccessfulAt: this.lastSuccessfulAt === undefined ? null : iso(this.lastSuccessfulAt),
      resourceLastSuccessfulAt: { ...this.resourceLastSuccessfulAt },
      nextCheckAt: nextCheckAt === null ? null : iso(nextCheckAt),
      nextRetryAt: retryAt === undefined ? null : iso(retryAt),
      consecutiveFailures: this.consecutiveFailures,
      staleResources,
    };
  }

  private async load<T>(
    resource: SpotifyReadResource,
    generation: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    try {
      const value = await loader();
      const invalidated = (this.generations.get(resource) ?? 0) !== generation;
      const successfulAt = this.now();
      this.cache.set(resource, {
        value,
        fetchedAt: successfulAt,
        invalidated,
      });
      this.resourceLastSuccessfulAt[resource] = iso(successfulAt);
      this.lastSuccessfulAt = Math.max(this.lastSuccessfulAt ?? successfulAt, successfulAt);
      if (invalidated) this.explicitlyStale.add(resource);
      else this.explicitlyStale.delete(resource);
      return value;
    } catch (error) {
      this.explicitlyStale.add(resource);
      const cached = this.cache.get(resource);
      if (cached && isSpotifyAvailabilityError(error)) {
        this.metrics.increment("staleFallbacksTotal");
        return cached.value as T;
      }
      throw error;
    }
  }

  private openCircuit(now: number, backoffIndex: number): void {
    if (this.rateLimitedUntil !== undefined && now < this.rateLimitedUntil) return;
    this.circuitBackoffIndex = backoffIndex;
    this.circuitOpenUntil = now + CIRCUIT_BACKOFF_MS[backoffIndex]!;
    this.connectivityRecoveryProbeAvailable = false;
    this.metrics.increment("circuitOpeningsTotal");
    this.connectivityMonitor?.start(() => this.offerConnectivityRecoveryProbe());
    this.logger.error({
      timestamp: iso(now),
      eventCode: "SPOTIFY_CIRCUIT_OPEN",
      consecutiveFailures: this.consecutiveFailures,
      backoffMs: CIRCUIT_BACKOFF_MS[backoffIndex]!,
      nextRetryAt: iso(this.circuitOpenUntil),
    });
  }

  private offerConnectivityRecoveryProbe(): void {
    if (
      this.circuitOpenUntil === undefined
      || this.rateLimitedUntil !== undefined
      || this.halfOpenProbeInFlight
    ) return;
    this.connectivityRecoveryProbeAvailable = true;
  }

  private recordBlockedRequest(reason: "rate_limited" | "offline"): void {
    this.metrics.increment("blockedRequestsTotal");
    this.metrics.increment(reason === "rate_limited" ? "rateLimitedBlocksTotal" : "offlineBlocksTotal");
  }

  private logTransportFailure(
    now: number,
    context: { method: string; endpoint: string; errorCode?: string },
  ): void {
    if (!this.failureSeries) {
      this.failureSeries = {
        startedAt: now,
        lastFailureAt: now,
        lastLoggedAt: now,
        total: 1,
        pending: 0,
        recoveryLogged: false,
      };
      this.logger.error({
        timestamp: iso(now),
        eventCode: "SPOTIFY_NETWORK_FAILURE",
        method: context.method,
        endpoint: context.endpoint,
        errorCode: context.errorCode ?? "UNKNOWN",
        consecutiveFailures: this.consecutiveFailures,
      });
      return;
    }

    this.failureSeries.total += 1;
    this.failureSeries.pending += 1;
    this.failureSeries.lastFailureAt = now;
    if (now - this.failureSeries.lastLoggedAt < FAILURE_SUMMARY_INTERVAL_MS) return;

    this.logger.error({
      timestamp: iso(now),
      eventCode: "SPOTIFY_NETWORK_FAILURE_SUMMARY",
      failuresSinceLastReport: this.failureSeries.pending,
      totalFailures: this.failureSeries.total,
      outageDurationMs: Math.max(0, now - this.failureSeries.startedAt),
    });
    this.failureSeries.pending = 0;
    this.failureSeries.lastLoggedAt = now;
  }

  private updateFailureSeriesAfterSuccess(now: number): void {
    const series = this.failureSeries;
    if (!series) return;
    const stableDurationMs = Math.max(0, now - series.lastFailureAt);
    if (!series.recoveryLogged && stableDurationMs >= RECOVERY_LOG_STABILITY_MS) {
      this.logger.info({
        timestamp: iso(now),
        eventCode: "SPOTIFY_NETWORK_RECOVERED",
        outageDurationMs: Math.max(0, now - series.startedAt),
        totalFailures: series.total,
      });
      series.recoveryLogged = true;
    }
    if (stableDurationMs >= FAILURE_SERIES_QUIET_CLOSE_MS) {
      this.failureSeries = undefined;
    }
  }
}

export function isSpotifyAvailabilityError(error: unknown): boolean {
  return (
    error instanceof UserVisibleError &&
    (error.code === "SPOTIFY_NETWORK" ||
      error.code === "SPOTIFY_AUTH_NETWORK" ||
      error.code === "SPOTIFY_BAD_TOKEN_RESPONSE" ||
      error.code === "SPOTIFY_UPSTREAM_UNAVAILABLE" ||
      error.code === "SPOTIFY_RATE_LIMITED")
  );
}

function iso(milliseconds: number): string {
  return new Date(milliseconds).toISOString();
}
