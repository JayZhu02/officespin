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
  requestedByName?: string | null;
}

export interface PlayerResponse {
  authorized: boolean;
  playback: PlaybackView | null;
  selectedDeviceId: string | null;
}

export interface QueueItemView extends PlayerItemView {
  position: number;
  requestedByName: string | null;
  requestedAt: string | null;
  estimatedWaitMs: number | null;
}

export interface QueueView {
  currentlyPlaying: PlayerItemView | null;
  /** Full Spotify queue length before the browser projection is capped. */
  totalItems: number;
  items: QueueItemView[];
  estimatedAt: string | null;
  totalEstimatedWaitMs: number | null;
}

export interface DevicesResponse {
  items: DeviceView[];
  selectedDeviceId: string | null;
}

export type SyncStatus = "fresh" | "stale" | "rate_limited" | "offline";

export type StaleResource = "playback" | "queue" | "devices";

export type ResourceLastSuccessfulAt = Record<StaleResource, string | null>;

export interface SyncState {
  status: SyncStatus;
  lastSuccessfulAt: string | null;
  resourceLastSuccessfulAt: ResourceLastSuccessfulAt;
  /** Next safe local snapshot check. This never overrides the Spotify API gate. */
  nextCheckAt: string | null;
  /** Next time an upstream Spotify API request is permitted. */
  nextRetryAt: string | null;
  consecutiveFailures: number;
  staleResources: StaleResource[];
}

export type BotConnectionStatus =
  | "stopped"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

export interface BotConnectionView {
  platform?: "dingtalk" | "feishu" | "wecom";
  connected: boolean;
  reconnecting: boolean;
  queuedMessages: number;
  droppedMessages: number;
  status: BotConnectionStatus;
}

export interface JukeboxSnapshot {
  schemaVersion: 1;
  generatedAt: string;
  authorized: boolean;
  playback: PlaybackView | null;
  queue: QueueView;
  devices: DeviceView[];
  selectedDeviceId: string | null;
  sync: SyncState;
  bot: BotConnectionView | null;
}

export interface SpotifyRuntimeMetricsView {
  apiAttempts: number;
  cacheHits: number;
  coalescedReads: number;
  staleResponses: number;
  circuitRejections: number;
  connectivityChecks: number;
  recoveryProbes: number;
}

export interface RuntimeInfoView {
  releaseId: string;
  startedAt: string;
  uptimeSeconds: number;
  pid: number;
}

export interface StorageHealthView {
  status: "ok" | "degraded";
  lastSuccessfulAt: string | null;
  lastFailureAt: string | null;
  consecutiveFailures: number;
}

export interface HealthResponse {
  ok: true;
  status: "ok" | "degraded";
  spotifyAuthorized: boolean;
  spotify: {
    authorized: boolean;
    status: SyncStatus;
    lastSuccessfulAt: string | null;
    staleResources: StaleResource[];
    nextCheckAt: string | null;
    nextRetryAt: string | null;
    consecutiveFailures: number;
    metrics: SpotifyRuntimeMetricsView;
  };
  dingtalk: BotConnectionView | null;
  feishu?: BotConnectionView | null;
  wecom?: BotConnectionView | null;
  chatPlatforms?: BotConnectionView[];
  storage: StorageHealthView;
  runtime: RuntimeInfoView;
  timestamp: string;
}

export type PlayerAction = "play" | "pause" | "next" | "previous";

export interface PlayerActionRequest {
  action: PlayerAction;
}

export interface PlayerVolumeRequest {
  volumePercent: number;
}

export interface PlayerSeekRequest {
  positionMs: number;
}

export interface PlayerDeviceRequest {
  deviceId: string;
  play: boolean;
}

export interface SearchTrackItemView {
  id: string;
  uri: string;
  name: string;
  artists: string;
  album: string | null;
  imageUrl: string | null;
  durationMs: number;
  externalUrl: string | null;
  explicit: boolean;
  sourceLabel: string | null;
}

export interface SearchTracksResponse {
  query: string;
  items: SearchTrackItemView[];
}

export interface QueueAddRequest {
  uri: string;
  requestedByName?: string;
}

export interface QueueAddResponse {
  ok: true;
  alreadyQueued: boolean;
  trackName: string;
  artists: string;
  deviceName: string | null;
  requestedByName: string | null;
  position: number | null;
  estimatedWaitMs: number | null;
  message: string;
}

export interface RequestHistoryItemView {
  trackUri: string;
  trackName: string;
  artists: string;
  requestedByName: string | null;
  requestedAt: string;
}

export interface RequestHistoryResponse {
  items: RequestHistoryItemView[];
}

export type LeaderboardPeriod = "all" | "30d" | "7d" | "today";

export interface LeaderboardTrackView {
  trackUri: string;
  trackName: string;
  artists: string;
  count: number;
}

export interface LeaderboardRequesterView {
  requestedByName: string;
  count: number;
}

export interface LeaderboardResponse {
  period: LeaderboardPeriod;
  sinceAt: string | null;
  totalRequests: number;
  topTracks: LeaderboardTrackView[];
  topRequesters: LeaderboardRequesterView[];
}

export interface QueueRandomRequest {
  requestedByName?: string;
}

export interface QueuePlaylistRequest {
  query: string;
  requestedByName?: string;
}

export interface QueuePlaylistTrackView {
  uri: string;
  name: string;
  artists: string;
  durationMs: number;
}

export interface QueuePlaylistResponse {
  ok: true;
  sourceTitle: string;
  tracks: QueuePlaylistTrackView[];
  skippedCount: number;
  deviceName: string | null;
  requestedByName: string | null;
  message: string;
}

export interface LyricsLineView {
  timeMs: number;
  text: string;
}

export interface LyricsResponse {
  found: boolean;
  synced: boolean;
  lines: LyricsLineView[];
  plainLyrics: string | null;
  source: "lrclib" | null;
}

export interface OfficeAutomationSettings {
  autoDjEnabled: boolean;
  autoDjMood: string;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  quietVolume: number;
  autoPauseEnabled: boolean;
  autoPauseTime: string;
  dailySummaryEnabled: boolean;
  blockedTerms: string[];
}

export interface ApiErrorResponse {
  error: string;
  message: string;
}
