export type {
  ApiErrorResponse,
  DeviceView,
  DevicesResponse,
  JukeboxSnapshot,
  PlaybackView,
  PlayerAction,
  PlayerItemView,
  PlayerResponse,
  QueueItemView,
  QueueView,
  StaleResource,
  SyncState,
  SyncStatus,
} from "../../src/control-api.js";

export type DeviceIssue = "no-device" | "select-device" | "offline" | "restricted" | null;
