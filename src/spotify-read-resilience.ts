import { UserVisibleError } from "./errors.js";

export const SPOTIFY_READ_RESOURCES = ["playback", "queue", "devices"] as const;

export type SpotifyReadResource = (typeof SPOTIFY_READ_RESOURCES)[number];
export type SpotifySyncStatus = "fresh" | "stale" | "rate_limited" | "offline";

export interface SyncState {
  status: SpotifySyncStatus;
  lastSuccessfulAt: string | null;
  nextRetryAt: string | null;
  consecutiveFailures: number;
  staleResources: SpotifyReadResource[];
}

export interface SpotifyLogEvent {
  timestamp: string;
  eventCode: string;
  [key: string]: string | number | boolean | null;
}

export interface SpotifyStructuredLogger {
  error(event: SpotifyLogEvent): void;
  info(event: SpotifyLogEvent): void;
}

export interface SpotifyResilienceOptions {
  now?: () => number;
  logger?: SpotifyStructuredLogger;
}

export interface SpotifyRequestPermit {
  readonly halfOpenProbe: boolean;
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
  lastLoggedAt: number;
  total: number;
  pending: number;
}

const CACHE_TTL_MS: Readonly<Record<SpotifyReadResource, number>> = {
  playback: 5_000,
  queue: 15_000,
  devices: 60_000,
};
const CIRCUIT_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const;
const FAILURE_SUMMARY_INTERVAL_MS = 60_000;

/**
 * Coordinates Spotify reads and transport availability for the whole process.
 * The cache is deliberately in-memory: a restart never invents player state.
 */
export class SpotifyReadResilience {
  private readonly now: () => number;
  private readonly logger: SpotifyStructuredLogger;
  private readonly cache = new Map<SpotifyReadResource, CacheEntry>();
  private readonly inFlight = new Map<SpotifyReadResource, Promise<unknown>>();
  private readonly generations = new Map<SpotifyReadResource, number>();
  private readonly explicitlyStale = new Set<SpotifyReadResource>(SPOTIFY_READ_RESOURCES);
  private lastSuccessfulAt?: number;
  private rateLimitedUntil?: number;
  private circuitOpenUntil?: number;
  private circuitBackoffIndex = -1;
  private halfOpenProbeInFlight = false;
  private consecutiveFailures = 0;
  private failureSeries?: FailureSeries;

  constructor(options: SpotifyResilienceOptions = {}) {
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? {
      error: (event) => console.error(JSON.stringify(event)),
      info: (event) => console.info(JSON.stringify(event)),
    };
  }

  async read<T>(resource: SpotifyReadResource, loader: () => Promise<T>): Promise<T> {
    const now = this.now();
    const cached = this.cache.get(resource);
    if (cached && !cached.invalidated && now - cached.fetchedAt < CACHE_TTL_MS[resource]) {
      return cached.value as T;
    }

    const current = this.inFlight.get(resource);
    if (current) return current as Promise<T>;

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
        throw new SpotifyRequestBlockedError("rate_limited", this.rateLimitedUntil);
      }
      this.rateLimitedUntil = undefined;
    }

    if (this.circuitOpenUntil === undefined) return { halfOpenProbe: false };
    if (now < this.circuitOpenUntil || this.halfOpenProbeInFlight) {
      throw new SpotifyRequestBlockedError("offline", this.circuitOpenUntil);
    }

    this.halfOpenProbeInFlight = true;
    return { halfOpenProbe: true };
  }

  recordTransportFailure(
    permit: SpotifyRequestPermit,
    context: { method: string; endpoint: string; errorCode?: string },
  ): void {
    const now = this.now();
    this.consecutiveFailures += 1;
    this.logTransportFailure(now, context);

    if (permit.halfOpenProbe) {
      this.halfOpenProbeInFlight = false;
      this.openCircuit(now, Math.min(this.circuitBackoffIndex + 1, CIRCUIT_BACKOFF_MS.length - 1));
      return;
    }

    if (this.circuitOpenUntil === undefined && this.consecutiveFailures >= 3) {
      this.openCircuit(now, 0);
    }
  }

  recordTransportResponse(_permit: SpotifyRequestPermit): void {
    const now = this.now();
    this.logRecovery(now);
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = undefined;
    this.circuitBackoffIndex = -1;
    this.halfOpenProbeInFlight = false;
  }

  recordRequestSuccess(): void {
    this.lastSuccessfulAt = this.now();
  }

  recordRateLimit(retryAfterMilliseconds: number): void {
    const now = this.now();
    const boundedDelay = Math.max(0, Math.trunc(retryAfterMilliseconds));
    const retryAt = now + boundedDelay;
    this.rateLimitedUntil = Math.max(this.rateLimitedUntil ?? 0, retryAt);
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
    const offline = this.circuitOpenUntil !== undefined || this.consecutiveFailures > 0;
    const status: SpotifySyncStatus = rateLimited
      ? "rate_limited"
      : offline
        ? "offline"
        : staleResources.length > 0
          ? "stale"
          : "fresh";
    const retryAt = rateLimited ? this.rateLimitedUntil : this.circuitOpenUntil;

    return {
      status,
      lastSuccessfulAt: this.lastSuccessfulAt === undefined ? null : iso(this.lastSuccessfulAt),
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
      this.cache.set(resource, {
        value,
        fetchedAt: this.now(),
        invalidated,
      });
      if (invalidated) this.explicitlyStale.add(resource);
      else this.explicitlyStale.delete(resource);
      return value;
    } catch (error) {
      this.explicitlyStale.add(resource);
      const cached = this.cache.get(resource);
      if (cached && isSpotifyAvailabilityError(error)) return cached.value as T;
      throw error;
    }
  }

  private openCircuit(now: number, backoffIndex: number): void {
    this.circuitBackoffIndex = backoffIndex;
    this.circuitOpenUntil = now + CIRCUIT_BACKOFF_MS[backoffIndex]!;
    this.logger.error({
      timestamp: iso(now),
      eventCode: "SPOTIFY_CIRCUIT_OPEN",
      consecutiveFailures: this.consecutiveFailures,
      backoffMs: CIRCUIT_BACKOFF_MS[backoffIndex]!,
      nextRetryAt: iso(this.circuitOpenUntil),
    });
  }

  private logTransportFailure(
    now: number,
    context: { method: string; endpoint: string; errorCode?: string },
  ): void {
    if (!this.failureSeries) {
      this.failureSeries = {
        startedAt: now,
        lastLoggedAt: now,
        total: 1,
        pending: 0,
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

  private logRecovery(now: number): void {
    const series = this.failureSeries;
    if (!series) return;
    this.logger.info({
      timestamp: iso(now),
      eventCode: "SPOTIFY_NETWORK_RECOVERED",
      outageDurationMs: Math.max(0, now - series.startedAt),
      totalFailures: series.total,
    });
    this.failureSeries = undefined;
  }
}

export function isSpotifyAvailabilityError(error: unknown): boolean {
  return (
    error instanceof UserVisibleError &&
    (error.code === "SPOTIFY_NETWORK" ||
      error.code === "SPOTIFY_AUTH_NETWORK" ||
      error.code === "SPOTIFY_RATE_LIMITED")
  );
}

function iso(milliseconds: number): string {
  return new Date(milliseconds).toISOString();
}
