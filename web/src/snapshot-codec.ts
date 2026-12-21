import type {
  BotConnectionStatus,
  BotConnectionView,
  DeviceView,
  PlaybackView,
  PlayerItemView,
  QueueItemView,
  StaleResource,
  SyncState,
  SyncStatus,
  WebJukeboxSnapshot,
  WebQueueView,
} from "./types";

export type SnapshotDecodeErrorCode =
  | "INVALID_SNAPSHOT"
  | "UNSUPPORTED_SNAPSHOT_VERSION";

export class SnapshotDecodeError extends Error {
  readonly code: SnapshotDecodeErrorCode;

  constructor(code: SnapshotDecodeErrorCode) {
    super(
      code === "UNSUPPORTED_SNAPSHOT_VERSION"
        ? "网页收到更新版本的数据，请刷新页面或更新应用"
        : "服务返回的数据格式不完整，已保留上次同步结果",
    );
    this.name = "SnapshotDecodeError";
    this.code = code;
  }
}

type UnknownRecord = Record<string, unknown>;

function invalid(): never {
  throw new SnapshotDecodeError("INVALID_SNAPSHOT");
}

function record(value: unknown): UnknownRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid();
  return value as UnknownRecord;
}

function string(value: unknown): string {
  if (typeof value !== "string") invalid();
  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") invalid();
  return value;
}

function finiteNumber(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number {
  if (
    typeof value !== "number"
    || !Number.isFinite(value)
    || value < minimum
    || value > maximum
  ) invalid();
  return value;
}

function nonNegativeInteger(value: unknown): number {
  const parsed = finiteNumber(value);
  if (!Number.isInteger(parsed)) invalid();
  return parsed;
}

function nullableString(value: unknown): string | null {
  return value === null ? null : string(value);
}

function isoTimestamp(value: unknown): string {
  const parsed = string(value);
  if (!Number.isFinite(Date.parse(parsed))) invalid();
  return parsed;
}

function nullableTimestamp(value: unknown): string | null {
  return value === null ? null : isoTimestamp(value);
}

function nullableNumber(value: unknown, maximum = Number.MAX_SAFE_INTEGER): number | null {
  return value === null ? null : finiteNumber(value, 0, maximum);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) invalid();
  return value as T;
}

function playerItem(value: unknown): PlayerItemView {
  const source = record(value);
  return {
    id: string(source.id),
    uri: string(source.uri),
    name: string(source.name),
    subtitle: string(source.subtitle),
    album: nullableString(source.album),
    imageUrl: nullableString(source.imageUrl),
    durationMs: nonNegativeInteger(source.durationMs),
    externalUrl: nullableString(source.externalUrl),
    explicit: boolean(source.explicit),
    type: oneOf(source.type, ["track", "episode"] as const),
  };
}

function nullablePlayerItem(value: unknown): PlayerItemView | null {
  return value === null ? null : playerItem(value);
}

function device(value: unknown): DeviceView {
  const source = record(value);
  return {
    id: nullableString(source.id),
    name: string(source.name),
    type: string(source.type),
    isActive: boolean(source.isActive),
    isRestricted: boolean(source.isRestricted),
    volumePercent: nullableNumber(source.volumePercent, 100),
    isSelected: boolean(source.isSelected),
  };
}

function nullableDevice(value: unknown): DeviceView | null {
  return value === null ? null : device(value);
}

function playback(value: unknown): PlaybackView {
  const source = record(value);
  return {
    isPlaying: boolean(source.isPlaying),
    progressMs: nonNegativeInteger(source.progressMs),
    item: nullablePlayerItem(source.item),
    device: nullableDevice(source.device),
    ...(source.requestedByName === undefined
      ? {}
      : { requestedByName: nullableString(source.requestedByName) }),
  };
}

function nullablePlayback(value: unknown): PlaybackView | null {
  return value === null ? null : playback(value);
}

function queueItem(value: unknown): QueueItemView {
  const source = record(value);
  return {
    ...playerItem(source),
    position: nonNegativeInteger(source.position),
    requestedByName: nullableString(source.requestedByName),
    requestedAt: nullableTimestamp(source.requestedAt),
    estimatedWaitMs: nullableNumber(source.estimatedWaitMs),
  };
}

function queue(value: unknown): WebQueueView {
  const source = record(value);
  if (!Array.isArray(source.items)) invalid();
  const items = source.items.map(queueItem);
  const totalItems = nonNegativeInteger(source.totalItems);
  if (totalItems < items.length) invalid();

  return {
    currentlyPlaying: nullablePlayerItem(source.currentlyPlaying),
    items,
    estimatedAt: nullableTimestamp(source.estimatedAt),
    totalEstimatedWaitMs: nullableNumber(source.totalEstimatedWaitMs),
    totalItems,
  };
}

const SYNC_STATUSES = ["fresh", "stale", "rate_limited", "offline"] as const;
const STALE_RESOURCES = ["playback", "queue", "devices"] as const;
const BOT_STATUSES = ["stopped", "connecting", "connected", "reconnecting", "disconnected"] as const;

function syncState(value: unknown): SyncState {
  const source = record(value);
  const resourceTimes = record(source.resourceLastSuccessfulAt);
  if (!Array.isArray(source.staleResources)) invalid();

  return {
    status: oneOf<SyncStatus>(source.status, SYNC_STATUSES),
    lastSuccessfulAt: nullableTimestamp(source.lastSuccessfulAt),
    resourceLastSuccessfulAt: {
      playback: nullableTimestamp(resourceTimes.playback),
      queue: nullableTimestamp(resourceTimes.queue),
      devices: nullableTimestamp(resourceTimes.devices),
    },
    nextCheckAt: nullableTimestamp(source.nextCheckAt),
    nextRetryAt: nullableTimestamp(source.nextRetryAt),
    consecutiveFailures: nonNegativeInteger(source.consecutiveFailures),
    staleResources: source.staleResources.map((resource) => (
      oneOf<StaleResource>(resource, STALE_RESOURCES)
    )),
  };
}

function nullableBot(value: unknown): BotConnectionView | null {
  if (value === null) return null;
  const source = record(value);
  const platform = source.platform === undefined
    ? undefined
    : oneOf<"dingtalk" | "feishu" | "wecom">(source.platform, ["dingtalk", "feishu", "wecom"]);
  return {
    ...(platform ? { platform } : {}),
    connected: boolean(source.connected),
    reconnecting: boolean(source.reconnecting),
    queuedMessages: nonNegativeInteger(source.queuedMessages),
    droppedMessages: nonNegativeInteger(source.droppedMessages),
    status: oneOf<BotConnectionStatus>(source.status, BOT_STATUSES),
  };
}

export function decodeJukeboxSnapshot(value: unknown): WebJukeboxSnapshot {
  const source = record(value);
  if (source.schemaVersion !== 1) {
    if (typeof source.schemaVersion === "number" && source.schemaVersion > 1) {
      throw new SnapshotDecodeError("UNSUPPORTED_SNAPSHOT_VERSION");
    }
    invalid();
  }

  if (!Array.isArray(source.devices)) invalid();
  return {
    schemaVersion: 1,
    generatedAt: isoTimestamp(source.generatedAt),
    authorized: boolean(source.authorized),
    playback: nullablePlayback(source.playback),
    queue: queue(source.queue),
    devices: source.devices.map(device),
    selectedDeviceId: nullableString(source.selectedDeviceId),
    sync: syncState(source.sync),
    bot: nullableBot(source.bot),
  };
}
