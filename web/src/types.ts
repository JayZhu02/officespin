export type {
  ApiErrorResponse,
  DeviceView,
  DevicesResponse,
  PlaybackView,
  PlayerAction,
  PlayerItemView,
  PlayerResponse,
  QueueItemView,
  QueueView,
} from "../../src/control-api.js";

export type DeviceIssue = "no-device" | "select-device" | "offline" | "restricted" | null;
