import type {
  SpotifyDevice,
  SpotifyImage,
  SpotifyPlayableItem,
  SpotifyPlaybackState,
  SpotifyQueue,
} from "./spotify-types.js";
import { formatChineseArtistsList } from "./chinese-music-matching.js";
import type {
  DeviceView,
  PlaybackView,
  PlayerItemView,
  QueueView,
} from "./control-api.js";
import { projectQueueItems } from "./queue-projection.js";

export interface QueueItemAttribution {
  requestedByName: string;
  requestedAt: number;
}

export interface QueueViewOptions {
  attributions?: readonly (QueueItemAttribution | null)[];
  currentRemainingMs?: number | null;
  /** Timestamp used as the base for cumulative queue estimates. */
  estimatedAt?: string | null;
}

export type {
  DeviceView,
  PlaybackView,
  PlayerItemView,
  QueueItemView,
  QueueView,
} from "./control-api.js";

export function toPlayerItemView(item: SpotifyPlayableItem): PlayerItemView {
  const common = {
    id: item.id,
    uri: item.uri,
    name: item.name,
    durationMs: nonNegativeInteger(item.duration_ms),
    externalUrl: nonEmptyString(item.external_urls?.spotify),
    explicit: item.explicit,
  };

  if ("artists" in item) {
    return {
      ...common,
      subtitle: formatChineseArtistsList(item.artists),
      album: nonEmptyString(item.album?.name),
      imageUrl: selectLargestImage(item.album?.images),
      type: "track",
    };
  }

  return {
    ...common,
    subtitle: nonEmptyString(item.show?.name) ?? "未知节目",
    album: null,
    imageUrl: null,
    type: "episode",
  };
}

export function toPlaybackView(
  state?: SpotifyPlaybackState | null,
  selectedDeviceId?: string | null,
  attribution?: QueueItemAttribution | null,
): PlaybackView {
  if (!state) {
    return {
      isPlaying: false,
      progressMs: 0,
      item: null,
      device: null,
    };
  }

  const item = state.item ? toPlayerItemView(state.item) : null;
  const requestedByName = item ? (attribution?.requestedByName.trim() || null) : null;
  return {
    isPlaying: state.is_playing,
    progressMs: nonNegativeInteger(state.progress_ms ?? 0),
    item,
    device: state.device ? toDeviceView(state.device, selectedDeviceId) : null,
    ...(attribution !== undefined ? { requestedByName } : {}),
  };
}

export function toQueueView(queue?: SpotifyQueue | null, options: QueueViewOptions = {}): QueueView {
  const fullQueue = queue?.queue ?? [];
  const projection = projectQueueItems(
    fullQueue,
    nullableNonNegativeInteger(options.currentRemainingMs),
  );
  const items = projection.items.slice(0, 30).map((entry) => {
    const view = toPlayerItemView(entry.item);
    const attribution = options.attributions?.[entry.index] ?? null;
    return {
      ...view,
      position: entry.position,
      requestedByName: attribution?.requestedByName.trim() || null,
      requestedAt: toIsoTimestamp(attribution?.requestedAt),
      estimatedWaitMs: entry.estimatedWaitMs,
    };
  });

  return {
    currentlyPlaying: queue?.currently_playing ? toPlayerItemView(queue.currently_playing) : null,
    totalItems: fullQueue.length,
    items,
    estimatedAt: items.length > 0 && projection.totalEstimatedWaitMs !== null
      ? nullableIsoTimestamp(options.estimatedAt)
      : null,
    totalEstimatedWaitMs: projection.totalEstimatedWaitMs,
  };
}

export function toDeviceViews(
  devices: readonly SpotifyDevice[],
  selectedDeviceId?: string | null,
): DeviceView[] {
  return devices.map((device) => toDeviceView(device, selectedDeviceId));
}

function toDeviceView(device: SpotifyDevice, selectedDeviceId?: string | null): DeviceView {
  const hasSelectedDevice = typeof selectedDeviceId === "string" && selectedDeviceId.length > 0;
  return {
    id: device.id,
    name: device.name,
    type: device.type,
    isActive: device.is_active,
    isRestricted: device.is_restricted,
    volumePercent: nullablePercent(device.volume_percent),
    isSelected: hasSelectedDevice ? device.id === selectedDeviceId : device.is_active,
  };
}

function selectLargestImage(images?: readonly SpotifyImage[]): string | null {
  let selected: { url: string; area: number } | undefined;
  for (const image of images ?? []) {
    const url = nonEmptyString(image.url);
    if (!url) continue;
    const width = positiveNumber(image.width);
    const height = positiveNumber(image.height);
    const area = width !== undefined && height !== undefined ? width * height : -1;
    if (!selected || area > selected.area) selected = { url, area };
  }
  return selected?.url ?? null;
}

function nonEmptyString(value: string | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function nonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function nullablePercent(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.trunc(value)));
}

function nullableNonNegativeInteger(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.trunc(value));
}

function toIsoTimestamp(value: number | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return new Date(value).toISOString();
}

function nullableIsoTimestamp(value: string | null | undefined): string | null {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

function positiveNumber(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
