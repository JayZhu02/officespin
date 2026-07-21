/**
 * Stable, browser-facing representations of Spotify player data.
 *
 * Keep this module free of Node-only imports so the React application can
 * consume the same contract during type checking without bundling server code.
 */
export interface PlayerItemView {
  id: string;
  uri: string;
  name: string;
  subtitle: string;
  album: string | null;
  imageUrl: string | null;
  durationMs: number;
  externalUrl: string | null;
  explicit: boolean;
  type: "track" | "episode";
}

export interface DeviceView {
  id: string | null;
  name: string;
  type: string;
  isActive: boolean;
  isRestricted: boolean;
  volumePercent: number | null;
  isSelected: boolean;
}

export interface PlaybackView {
  isPlaying: boolean;
  progressMs: number;
  item: PlayerItemView | null;
  device: DeviceView | null;
}

export interface PlayerResponse {
  authorized: boolean;
  playback: PlaybackView | null;
  selectedDeviceId: string | null;
}

export interface QueueItemView extends PlayerItemView {
  position: number;
}

export interface QueueView {
  currentlyPlaying: PlayerItemView | null;
  items: QueueItemView[];
}

export interface DevicesResponse {
  items: DeviceView[];
  selectedDeviceId: string | null;
}

export type PlayerAction = "play" | "pause" | "next" | "previous";

export interface PlayerActionRequest {
  action: PlayerAction;
}

export interface PlayerVolumeRequest {
  volumePercent: number;
}

export interface PlayerDeviceRequest {
  deviceId: string;
  play: boolean;
}

export interface ApiErrorResponse {
  error: string;
  message: string;
}
