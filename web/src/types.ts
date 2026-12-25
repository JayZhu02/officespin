export type {
  ApiErrorResponse,
  BotConnectionStatus,
  BotConnectionView,
  DeviceView,
  DevicesResponse,
  JukeboxSnapshot,
  LeaderboardPeriod,
  LeaderboardRequesterView,
  LeaderboardResponse,
  LeaderboardTrackView,
  LyricsLineView,
  LyricsResponse,
  OfficeAutomationSettings,
  PlaybackView,
  PlayerAction,
  PlayerItemView,
  PlayerResponse,
  QueueAddRequest,
  QueueAddResponse,
  QueueItemView,
  QueuePlaylistRequest,
  QueuePlaylistResponse,
  QueuePlaylistTrackView,
  QueueRandomRequest,
  QueueView,
  RequestHistoryItemView,
  RequestHistoryResponse,
  SearchTrackItemView,
  SearchTracksResponse,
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

export type AppView = "player" | "settings";

export type ChatPlatformId = "dingtalk" | "feishu" | "wecom";

export type SecretSource = "environment" | "web" | "unset";

export type AdminSecretField =
  | "dingtalk.clientSecret"
  | "feishu.appSecret"
  | "wecom.secret"
  | "spotify.clientSecret";

export interface AdminSecretDescriptor {
  configured: boolean;
  source: SecretSource;
  environmentConfigured?: boolean;
}

export type SecretOperation =
  | { mode: "keep" }
  | { mode: "replace"; value: string }
  | { mode: "inherit" }
  | { mode: "clear" };

export interface FeishuAdminSettings {
  appId: string;
  requireMention: boolean;
  allowDirectMessages: boolean;
  adminOpenIds: string[];
  replyInThread?: boolean;
  announceNowPlaying?: boolean;
  announceMentionRequester?: boolean;
  reactOnReceive?: boolean;
}

export interface DingTalkAdminSettings {
  clientId: string;
  adminIds: string[];
  queueLimit: number;
  busyCooldownSeconds: number;
}

export interface WeComAdminSettings {
  botId: string;
  allowDirectMessages: boolean;
  adminUserIds: string[];
}

export interface SpotifyAdminSettings {
  clientId: string;
  deviceName: string;
  proxyUrl: string;
}

export interface RequestPolicyAdminSettings {
  allowExplicit: boolean;
  deduplicateWindowMinutes: number;
  searchSessionMinutes: number;
  skipCooldownSeconds?: number;
  skipVoteThreshold?: number;
}

export interface AdminEditableSettings {
  activeChatPlatform: ChatPlatformId;
  feishu: FeishuAdminSettings;
  dingtalk: DingTalkAdminSettings;
  wecom?: WeComAdminSettings;
  spotify: SpotifyAdminSettings;
  requestPolicy: RequestPolicyAdminSettings;
}

export interface ChatPlatformStatus {
  platform: ChatPlatformId;
  active: boolean;
  connected: boolean;
  reconnecting?: boolean;
  message?: string | null;
}

export interface AdminBootstrapView {
  host: string;
  port: number;
  dataDir: string;
  logDir: string;
}

export interface AdminRuntimeView {
  appVersion?: string;
  nodeVersion?: string;
  uptimeSeconds?: number;
  environment?: string;
}

export interface AdminSettingsResponse {
  schemaVersion: 1;
  revision: number;
  settings: AdminEditableSettings;
  secrets: Partial<Record<AdminSecretField, AdminSecretDescriptor>>;
  platforms: ChatPlatformStatus[];
  bootstrap: AdminBootstrapView;
  runtime?: AdminRuntimeView;
  runtimeApplication?: {
    status: "applied" | "restart_required";
    message: string | null;
  };
  spotifyAuthorized: boolean;
}

export type AdminSecretOperations = Partial<Record<AdminSecretField, SecretOperation>>;

export interface UpdateAdminSettingsRequest {
  revision: number;
  settings: AdminEditableSettings;
  secrets: AdminSecretOperations;
}

export interface TestChatPlatformRequest {
  settings: AdminEditableSettings;
  secrets: AdminSecretOperations;
}

export interface TestChatPlatformResponse {
  ok: boolean;
  message: string;
}
