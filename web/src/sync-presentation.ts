import type { StaleResource, SyncState } from "./types";

export const PLAYBACK_FRESH_MS = 15_000;
export const QUEUE_FRESH_MS = 15_000;
export const DEVICES_FRESH_MS = 60_000;
export const RECOVERED_HOLD_MS = 5_000;

export type SyncUiStatus = "fresh" | "waiting" | "probing" | "recovered";

export interface ResourceFreshness {
  ageMs: number | null;
  expired: boolean;
  stale: boolean;
}

export type ResourceFreshnessMap = Record<StaleResource, ResourceFreshness>;

const MAX_AGES: Record<StaleResource, number> = {
  playback: PLAYBACK_FRESH_MS,
  queue: QUEUE_FRESH_MS,
  devices: DEVICES_FRESH_MS,
};

function freshnessFor(
  sync: SyncState | null,
  resource: StaleResource,
  now: number,
): ResourceFreshness {
  const timestamp = sync?.resourceLastSuccessfulAt[resource] ?? null;
  const parsed = timestamp === null ? Number.NaN : Date.parse(timestamp);
  const ageMs = Number.isFinite(parsed) ? Math.max(0, now - parsed) : null;
  const expired = ageMs === null || ageMs > MAX_AGES[resource];
  return {
    ageMs,
    expired,
    stale: expired || Boolean(sync?.staleResources.includes(resource)),
  };
}

export function resourceFreshness(sync: SyncState | null, now: number): ResourceFreshnessMap {
  return {
    playback: freshnessFor(sync, "playback", now),
    queue: freshnessFor(sync, "queue", now),
    devices: freshnessFor(sync, "devices", now),
  };
}

export function remainingEstimateMs(
  estimateMs: number | null,
  estimatedAt: string | null,
  now: number,
  isPlaying: boolean,
): number | null {
  if (estimateMs === null) return null;
  const parsed = estimatedAt === null ? Number.NaN : Date.parse(estimatedAt);
  const elapsedMs = isPlaying && Number.isFinite(parsed) ? Math.max(0, now - parsed) : 0;
  return Math.max(0, estimateMs - elapsedMs);
}

export function syncUiLabel(status: SyncUiStatus): string {
  switch (status) {
    case "fresh":
      return "Spotify 同步正常";
    case "waiting":
      return "正在等待安全重试";
    case "probing":
      return "正在检查 Spotify 连接";
    case "recovered":
      return "Spotify 同步已恢复";
  }
}
