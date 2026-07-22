import type {
  SpotifyPlayableItem,
  SpotifyPlaybackState,
} from "./spotify-types.js";

export interface QueueProjectionItem {
  item: SpotifyPlayableItem;
  index: number;
  position: number;
  estimatedWaitMs: number | null;
}

export interface QueueProjection {
  items: QueueProjectionItem[];
  totalEstimatedWaitMs: number | null;
}

/**
 * Builds the single cumulative-wait model shared by HTTP and bot views.
 * A null current wait deliberately propagates to every ETA instead of
 * inventing a player position when playback has never synchronized.
 */
export function projectQueueItems(
  items: readonly SpotifyPlayableItem[],
  currentRemainingMs: number | null,
): QueueProjection {
  let wait = nullableDuration(currentRemainingMs);
  const projected = items.map((item, index) => {
    const estimatedWaitMs = wait;
    if (wait !== null) wait += duration(item.duration_ms);
    return {
      item,
      index,
      position: index + 1,
      estimatedWaitMs,
    };
  });

  return {
    items: projected,
    totalEstimatedWaitMs: projected.length > 0 ? wait : null,
  };
}

export function playbackRemainingMs(playback?: SpotifyPlaybackState | null): number | null {
  if (!playback?.item) return null;
  return Math.max(
    0,
    duration(playback.item.duration_ms) - duration(playback.progress_ms),
  );
}

/** Returns a queue entry only when the target occurs exactly once. */
export function findUniqueQueueItem(
  projection: QueueProjection,
  predicate: (item: SpotifyPlayableItem) => boolean,
): QueueProjectionItem | null {
  let match: QueueProjectionItem | undefined;
  for (const entry of projection.items) {
    if (!predicate(entry.item)) continue;
    if (match) return null;
    match = entry;
  }
  return match ?? null;
}

function nullableDuration(value: number | null): number | null {
  return value === null ? null : duration(value);
}

function duration(value: number | null | undefined): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value ?? 0)) : 0;
}
