export type {
  ApiErrorResponse,
  BotConnectionStatus,
  BotConnectionView,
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

import type { JukeboxSnapshot, QueueView } from "../../src/control-api.js";

export type WebQueueView = QueueView;

export type WebJukeboxSnapshot = Omit<JukeboxSnapshot, "queue"> & {
  queue: WebQueueView;
};

export type DeviceIssue = "no-device" | "select-device" | "offline" | "restricted" | null;
