import type { SpotifyRuntimeMetricsView } from "./control-api.js";

export const SPOTIFY_RUNTIME_METRIC_NAMES = [
  "cacheHitsTotal",
  "cacheMissesTotal",
  "coalescedReadsTotal",
  "staleFallbacksTotal",
  "requestPermitsTotal",
  "blockedRequestsTotal",
  "rateLimitedBlocksTotal",
  "offlineBlocksTotal",
  "halfOpenProbesTotal",
  "upstreamRequestsTotal",
  "upstreamResponsesTotal",
  "transportFailuresTotal",
  "rateLimitsTotal",
  "circuitOpeningsTotal",
  "connectivityChecksTotal",
  "connectivityUnreachableTotal",
  "connectivityRestoredTotal",
  "connectivityEarlyProbesTotal",
] as const;

export type SpotifyRuntimeMetricName = (typeof SPOTIFY_RUNTIME_METRIC_NAMES)[number];

export type SpotifyRuntimeMetricsSnapshot = {
  startedAt: string;
} & Record<SpotifyRuntimeMetricName, number>;

/** In-process monotonic counters used by health/doctor/soak integrations. */
export class SpotifyRuntimeMetrics {
  private readonly counts = new Map<SpotifyRuntimeMetricName, number>();
  private readonly startedAt: number;

  constructor(now: () => number = Date.now) {
    this.startedAt = now();
    for (const name of SPOTIFY_RUNTIME_METRIC_NAMES) this.counts.set(name, 0);
  }

  increment(name: SpotifyRuntimeMetricName, amount = 1): void {
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new Error("runtime metric increments must be non-negative safe integers");
    }
    this.counts.set(name, (this.counts.get(name) ?? 0) + amount);
  }

  snapshot(): SpotifyRuntimeMetricsSnapshot {
    const values = Object.fromEntries(
      SPOTIFY_RUNTIME_METRIC_NAMES.map((name) => [name, this.counts.get(name) ?? 0]),
    ) as Record<SpotifyRuntimeMetricName, number>;
    return {
      startedAt: new Date(this.startedAt).toISOString(),
      ...values,
    };
  }

  /** Stable, deliberately small health/API projection. */
  view(): SpotifyRuntimeMetricsView {
    return {
      apiAttempts: this.value("upstreamRequestsTotal"),
      cacheHits: this.value("cacheHitsTotal"),
      coalescedReads: this.value("coalescedReadsTotal"),
      staleResponses: this.value("staleFallbacksTotal"),
      circuitRejections: this.value("offlineBlocksTotal"),
      connectivityChecks: this.value("connectivityChecksTotal"),
      recoveryProbes: this.value("connectivityEarlyProbesTotal"),
    };
  }

  private value(name: SpotifyRuntimeMetricName): number {
    return this.counts.get(name) ?? 0;
  }
}
