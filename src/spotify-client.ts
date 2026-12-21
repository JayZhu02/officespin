import http from "node:http";
import https from "node:https";
import axios, { type AxiosProxyConfig, type AxiosResponse } from "axios";

import type { AppConfig } from "./config.js";
import {
  ConnectivityMonitor,
  connectivityTarget,
  createTcpConnectivityCheck,
  type ConnectivityMonitorLike,
} from "./connectivity-monitor.js";
import type { SpotifyRuntimeMetricsView } from "./control-api.js";
import { UserVisibleError } from "./errors.js";
import {
  SpotifyRuntimeMetrics,
  type SpotifyRuntimeMetricsSnapshot,
} from "./runtime-metrics.js";
import {
  SpotifyReadResilience,
  SpotifyRequestBlockedError,
  type SpotifyReadResource,
  type SpotifyRequestPermit,
  type SpotifyStructuredLogger,
  type SyncState,
} from "./spotify-read-resilience.js";
import type {
  SpotifyDevice,
  SpotifyPlaybackState,
  SpotifyQueue,
  SpotifyTrack,
} from "./spotify-types.js";
import { parseSpotifyTrackReference } from "./spotify-track-reference.js";
import { SpotifyTokenStore, type StoredSpotifyToken } from "./token-store.js";

const SPOTIFY_API = "https://api.spotify.com/v1";
const SPOTIFY_ACCOUNTS = "https://accounts.spotify.com";
const READ_REQUEST_ATTEMPTS = 2;
const READ_REQUEST_RETRY_MIN_DELAY_MS = 300;
const READ_REQUEST_RETRY_MAX_DELAY_MS = 700;
const OAUTH_SCOPES = [
  "user-modify-playback-state",
  "user-read-playback-state",
  "user-read-currently-playing",
];

interface TokenResponse {
  access_token: string;
  token_type: string;
  scope?: string;
  expires_in: number;
  refresh_token?: string;
}

interface SearchResponse {
  tracks?: {
    items: SpotifyTrack[];
  };
}

interface DevicesResponse {
  devices: SpotifyDevice[];
}

export type { SpotifyReadResource, SyncState } from "./spotify-read-resilience.js";

export interface SpotifyClientOptions {
  now?: () => number;
  random?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  logger?: SpotifyStructuredLogger;
  metrics?: SpotifyRuntimeMetrics;
  connectivityMonitor?: ConnectivityMonitorLike;
}

export class SpotifyClient {
  private token?: StoredSpotifyToken;
  private refreshPromise?: Promise<string>;
  private selectedDeviceId?: string;
  private readonly proxy: AxiosProxyConfig | false;
  private readonly proxyHttpAgent?: http.Agent;
  private readonly proxyHttpsAgent?: https.Agent;
  private readonly resilience: SpotifyReadResilience;
  private readonly metrics: SpotifyRuntimeMetrics;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly logger: SpotifyStructuredLogger;

  constructor(
    private readonly config: AppConfig["spotify"],
    private readonly tokenStore: SpotifyTokenStore,
    options: SpotifyClientOptions = {},
  ) {
    this.proxy = toAxiosProxyConfig(config.proxyUrl);
    if (this.proxy) {
      // Local HTTP proxies (e.g. Clash/Mihomo) often drop idle CONNECT tunnels silently,
      // causing ECONNRESET when Node's default keep-alive agent reuses a stale socket.
      this.proxyHttpAgent = new http.Agent({ keepAlive: false });
      this.proxyHttpsAgent = new https.Agent({ keepAlive: false });
    }
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.sleep = options.sleep ?? delay;
    this.metrics = options.metrics ?? new SpotifyRuntimeMetrics(this.now);
    this.logger = options.logger ?? {
      error: (event: { eventCode: string; [key: string]: unknown }) => console.error(JSON.stringify(event)),
      info: (event: { eventCode: string; [key: string]: unknown }) => console.info(JSON.stringify(event)),
    };
    const monitor = options.connectivityMonitor ?? new ConnectivityMonitor({
      check: createTcpConnectivityCheck(connectivityTarget(config.proxyUrl)),
      logger: this.logger,
      metrics: this.metrics,
      now: this.now,
    });
    this.resilience = new SpotifyReadResilience({
      now: this.now,
      logger: this.logger,
      metrics: this.metrics,
      connectivityMonitor: monitor,
    });
  }

  async initialize(): Promise<void> {
    this.token = await this.tokenStore.load();
  }

  isAuthorized(): boolean {
    return Boolean(this.token?.refreshToken);
  }

  createAuthorizationUrl(state: string): string {
    const url = new URL("/authorize", SPOTIFY_ACCOUNTS);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      response_type: "code",
      redirect_uri: this.config.redirectUri,
      scope: OAUTH_SCOPES.join(" "),
      state,
    }).toString();
    return url.toString();
  }

  async exchangeAuthorizationCode(code: string): Promise<void> {
    const response = await this.requestToken(
      new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: this.config.redirectUri,
      }),
    );

    if (!response.refresh_token) {
      throw new UserVisibleError("Spotify 没有返回 refresh token，请重新发起授权。", "SPOTIFY_NO_REFRESH_TOKEN");
    }

    this.token = toStoredToken(response, response.refresh_token, this.now());
    await this.tokenStore.save(this.token);
    this.invalidateReadCache();
  }

  async resolveTrack(input: string, allowExplicit: boolean): Promise<SpotifyTrack> {
    const query = input.trim();
    if (!query) {
      throw new UserVisibleError("请在“点歌”后写歌名，也可以直接粘贴 Spotify 曲目链接。", "EMPTY_SONG_QUERY");
    }

    const trackId = parseSpotifyTrackId(query);
    if (trackId) {
      const track = await this.api<SpotifyTrack>(`/tracks/${encodeURIComponent(trackId)}`);
      if (!track) throw new UserVisibleError("没有找到这首 Spotify 曲目。", "TRACK_NOT_FOUND");
      this.assertPlayable(track, allowExplicit);
      return track;
    }

    const results = await this.searchTracks(query, allowExplicit, 1);
    const selected = results[0];
    if (selected) return selected;
    throw new UserVisibleError(`没有搜到“${query}”，试试补充歌手名或粘贴 Spotify 曲目链接。`, "TRACK_NOT_FOUND");
  }

  async searchTracks(query: string, allowExplicit: boolean, limit = 5): Promise<SpotifyTrack[]> {
    const normalized = query.trim();
    if (!normalized) {
      throw new UserVisibleError("请在“搜索+”后输入歌名、歌手或专辑名。", "EMPTY_SEARCH_QUERY");
    }

    const safeLimit = Math.max(1, Math.min(10, Math.trunc(limit)));
    // Spotify 的普通 q 搜索会对歌名、歌手、专辑等字段做相关性/模糊匹配。
    const params = new URLSearchParams({ q: normalized, type: "track", limit: "10" });
    const response = await this.api<SearchResponse>(`/search?${params.toString()}`);
    const items = response?.tracks?.items ?? [];
    const playable = items.filter((track) => track.is_playable !== false);
    const allowed = playable.filter((track) => allowExplicit || !track.explicit).slice(0, safeLimit);

    if (allowed.length > 0) return allowed;
    if (!allowExplicit && playable.some((track) => track.explicit)) {
      throw new UserVisibleError("搜到的结果都标记为 Explicit；办公室模式已禁止这类曲目。", "EXPLICIT_ONLY");
    }
    throw new UserVisibleError(
      `没有搜到“${normalized}”，可以换成“歌名 歌手”或“歌名 专辑名”再试。`,
      "TRACK_NOT_FOUND",
    );
  }

  async getPlaylistTracks(
    playlistId: string,
    allowExplicit: boolean,
    limit = 50,
  ): Promise<{ name: string; tracks: SpotifyTrack[] }> {
    const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
    const params = new URLSearchParams({
      fields: "name,tracks.items(track(id,uri,name,duration_ms,explicit,is_playable,artists(id,name),album(name,images),external_urls))",
      limit: String(safeLimit),
    });
    const response = await this.api<{
      name?: string;
      tracks?: { items?: Array<{ track?: SpotifyTrack | null }> };
    }>(`/playlists/${encodeURIComponent(playlistId)}?${params.toString()}`);
    const items = response?.tracks?.items ?? [];
    const tracks = items
      .map((entry) => entry?.track)
      .filter((track): track is SpotifyTrack => Boolean(
        track
        && typeof track.uri === "string"
        && track.uri.startsWith("spotify:track:")
        && track.is_playable !== false
        && (allowExplicit || !track.explicit),
      ));
    if (tracks.length === 0) {
      throw new UserVisibleError(
        "这个歌单里没有找到可播放的曲目（可能为空或受地区/Explicit 策略限制）。",
        "PLAYLIST_EMPTY",
      );
    }
    return {
      name: response?.name?.trim() || "Spotify 歌单",
      tracks,
    };
  }

  async addToQueue(track: SpotifyTrack): Promise<SpotifyDevice> {
    const device = await this.resolveTargetDevice();
    const params = new URLSearchParams({ uri: track.uri });
    if (device.id) params.set("device_id", device.id);
    await this.api<void>(`/me/player/queue?${params.toString()}`, { method: "POST" });
    this.invalidateReadCache("queue");
    return device;
  }

  async getPlaybackState(): Promise<SpotifyPlaybackState | undefined> {
    return this.resilience.read("playback", () => this.api<SpotifyPlaybackState>("/me/player"));
  }

  async getQueue(): Promise<SpotifyQueue> {
    return this.resilience.read("queue", async () => (
      (await this.api<SpotifyQueue>("/me/player/queue")) ?? {
        currently_playing: null,
        queue: [],
      }
    ));
  }

  async getDevices(): Promise<SpotifyDevice[]> {
    return this.resilience.read("devices", async () => {
      const response = await this.api<DevicesResponse>("/me/player/devices");
      return response?.devices ?? [];
    });
  }

  getSyncState(): SyncState {
    return this.resilience.getSyncState();
  }

  getRuntimeMetrics(): SpotifyRuntimeMetricsView {
    return this.metrics.view();
  }

  getDetailedRuntimeMetrics(): SpotifyRuntimeMetricsSnapshot {
    return this.metrics.snapshot();
  }

  invalidateReadCache(...resources: SpotifyReadResource[]): void {
    this.resilience.invalidate(...resources);
  }

  getSelectedDeviceId(): string | undefined {
    return this.selectedDeviceId;
  }

  async selectDevice(deviceId: string, play = false): Promise<SpotifyDevice> {
    const normalizedDeviceId = deviceId.trim();
    if (!normalizedDeviceId) {
      throw new UserVisibleError("请选择一个 Spotify 播放设备。", "DEVICE_ID_REQUIRED");
    }

    const devices = await this.getDevices();
    const selected = devices.find((device) => device.id === normalizedDeviceId);
    if (!selected) {
      throw new UserVisibleError(
        "找不到所选 Spotify 设备，设备可能已经离线。请刷新设备列表后重试。",
        "DEVICE_NOT_FOUND",
      );
    }
    if (selected.is_restricted) {
      throw new UserVisibleError(
        `Spotify 设备“${selected.name}”不允许远程控制，请选择其他设备。`,
        "DEVICE_RESTRICTED",
      );
    }

    await this.api<void>("/me/player", {
      method: "PUT",
      body: JSON.stringify({ device_ids: [normalizedDeviceId], play }),
    });
    this.selectedDeviceId = normalizedDeviceId;
    this.invalidateReadCache("playback", "devices");
    return selected;
  }

  async skipToNext(): Promise<void> {
    const device = await this.resolveTargetDevice();
    await this.api<void>(withDevice("/me/player/next", device), { method: "POST" });
    this.invalidateReadCache("playback", "queue");
  }

  async skipToPrevious(): Promise<void> {
    const device = await this.resolveTargetDevice();
    await this.api<void>(withDevice("/me/player/previous", device), { method: "POST" });
    this.invalidateReadCache("playback", "queue");
  }

  async pause(): Promise<void> {
    const device = await this.resolveTargetDevice();
    await this.api<void>(withDevice("/me/player/pause", device), { method: "PUT" });
    this.invalidateReadCache("playback");
  }

  async resume(): Promise<void> {
    const device = await this.resolveTargetDevice();
    await this.api<void>(withDevice("/me/player/play", device), { method: "PUT" });
    this.invalidateReadCache("playback");
  }

  async setVolume(volumePercent: number): Promise<void> {
    const device = await this.resolveTargetDevice();
    const params = new URLSearchParams({ volume_percent: String(volumePercent) });
    if (device.id) params.set("device_id", device.id);
    await this.api<void>(`/me/player/volume?${params.toString()}`, { method: "PUT" });
    this.invalidateReadCache("playback", "devices");
  }

  async seekToPosition(positionMs: number): Promise<void> {
    const normalized = Math.max(0, Math.round(positionMs));
    if (!Number.isFinite(normalized)) {
      throw new UserVisibleError("播放进度参数无效。", "INVALID_SEEK_POSITION");
    }
    const device = await this.resolveTargetDevice();
    const params = new URLSearchParams({ position_ms: String(normalized) });
    if (device.id) params.set("device_id", device.id);
    await this.api<void>(`/me/player/seek?${params.toString()}`, { method: "PUT" });
    this.invalidateReadCache("playback");
  }

  private assertPlayable(track: SpotifyTrack, allowExplicit: boolean): void {
    if (track.is_playable === false) {
      throw new UserVisibleError("这首歌在当前 Spotify 账号所在地区不可播放。", "TRACK_UNPLAYABLE");
    }
    if (track.explicit && !allowExplicit) {
      throw new UserVisibleError("这首歌标记为 Explicit；办公室模式已禁止这类曲目。", "EXPLICIT_TRACK");
    }
  }

  private async resolveTargetDevice(): Promise<SpotifyDevice> {
    const allDevices = await this.getDevices();

    if (this.selectedDeviceId) {
      const selected = allDevices.find((device) => device.id === this.selectedDeviceId);
      if (!selected) {
        throw new UserVisibleError(
          "网页中选择的 Spotify 设备已经离线，请刷新设备列表并重新选择。",
          "DEVICE_NOT_FOUND",
        );
      }
      if (selected.is_restricted) {
        throw new UserVisibleError(
          `Spotify 设备“${selected.name}”不允许远程控制，请选择其他设备。`,
          "DEVICE_RESTRICTED",
        );
      }
      return selected;
    }

    const devices = allDevices.filter((device) => device.id && !device.is_restricted);
    const availableNames = devices.map((device) => device.name).join("、") || "无";

    if (this.config.deviceName) {
      const configured = devices.find(
        (device) => device.name.localeCompare(this.config.deviceName ?? "", undefined, { sensitivity: "accent" }) === 0,
      );
      if (!configured) {
        throw new UserVisibleError(
          `找不到配置的播放设备“${this.config.deviceName}”。当前可用设备：${availableNames}。`,
          "DEVICE_NOT_FOUND",
        );
      }
      return configured;
    }

    const active = devices.find((device) => device.is_active);
    if (active) return active;
    if (devices.length === 1 && devices[0]) return devices[0];

    if (devices.length === 0) {
      throw new UserVisibleError("没有可用的 Spotify 设备。请打开公司电脑上的 Spotify，并先手动播放一次。", "NO_DEVICE");
    }
    throw new UserVisibleError(
      `当前没有活跃设备。请在 .env 的 SPOTIFY_DEVICE_NAME 中选择：${availableNames}。`,
      "NO_ACTIVE_DEVICE",
    );
  }

  private async api<T>(path: string, init: RequestInit = {}, retryAfterRefresh = true): Promise<T | undefined> {
    const method = (init.method ?? "GET").toUpperCase();
    const attempts = method === "GET" || method === "HEAD" ? READ_REQUEST_ATTEMPTS : 1;
    const endpoint = path.split("?", 1)[0] ?? path;
    let response: AxiosResponse<T> | undefined;
    let lastUpstreamStatus: number | undefined;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const accessToken = await this.getAccessToken();
      let permit: SpotifyRequestPermit;
      try {
        permit = this.resilience.beforeRequest();
      } catch (error) {
        if (error instanceof SpotifyRequestBlockedError) {
          throw availabilityError(error);
        }
        throw error;
      }

      try {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${accessToken}`);
        if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
        if (this.proxy && !headers.has("Connection")) headers.set("Connection", "close");

        this.metrics.increment("upstreamRequestsTotal");
        response = await axios.request<T>({
          url: `${SPOTIFY_API}${path}`,
          method,
          headers: Object.fromEntries(headers.entries()),
          data: init.body,
          proxy: this.proxy,
          ...(this.proxyHttpAgent ? { httpAgent: this.proxyHttpAgent } : {}),
          ...(this.proxyHttpsAgent ? { httpsAgent: this.proxyHttpsAgent } : {}),
          timeout: 15_000,
          validateStatus: () => true,
        });
        this.metrics.increment("upstreamResponsesTotal");
      } catch (error) {
        this.resilience.recordTransportFailure(permit, {
          method,
          endpoint,
          errorCode: networkErrorCode(error),
          countsTowardCircuit: attempt >= attempts || permit.halfOpenProbe,
        });
        if (attempt >= attempts) {
          if (error instanceof UserVisibleError) throw error;
          throw spotifyNetworkError(Boolean(this.proxy));
        }
        await this.sleep(randomRetryDelay(this.random));
        continue;
      }

      if (response.status >= 500) {
        lastUpstreamStatus = response.status;
        this.resilience.recordTransportFailure(permit, {
          method,
          endpoint,
          errorCode: `HTTP_${response.status}`,
          countsTowardCircuit: attempt >= attempts || permit.halfOpenProbe,
        });
        response = undefined;
        if (attempt >= attempts) break;
        await this.sleep(randomRetryDelay(this.random));
        continue;
      }
      this.resilience.recordTransportResponse(permit);
      break;
    }

    if (!response) {
      if (lastUpstreamStatus !== undefined) throw spotifyUpstreamError(lastUpstreamStatus);
      throw spotifyNetworkError(Boolean(this.proxy));
    }
    if (response.status === 401 && retryAfterRefresh) {
      await this.getAccessToken(true);
      return this.api<T>(path, init, false);
    }
    if (response.status === 429) {
      const retryAfter = headerValue(response.headers["retry-after"]);
      this.resilience.recordRateLimit(parseRetryAfterMilliseconds(retryAfter, this.now()));
      throwSpotifyApiError(response.status, response.data, retryAfter);
    }
    if (response.status < 200 || response.status >= 300) {
      throwSpotifyApiError(response.status, response.data, headerValue(response.headers["retry-after"]));
    }
    this.resilience.recordRequestSuccess();
    if (response.status === 204) return undefined;
    return response.data;
  }

  private async getAccessToken(forceRefresh = false): Promise<string> {
    if (!this.token) {
      throw new UserVisibleError(
        "Spotify 尚未连接。请管理员在播放电脑打开 http://127.0.0.1:3000/ 完成授权。",
        "SPOTIFY_NOT_AUTHORIZED",
      );
    }

    if (!forceRefresh && this.token.expiresAt - this.now() > 60_000) return this.token.accessToken;
    if (this.refreshPromise) return this.refreshPromise;

    const promise = this.refreshAccessToken();
    this.refreshPromise = promise;
    try {
      return await promise;
    } finally {
      if (this.refreshPromise === promise) this.refreshPromise = undefined;
    }
  }

  private async refreshAccessToken(): Promise<string> {
    if (!this.token) throw new Error("Cannot refresh a missing token");

    let response: TokenResponse;
    try {
      response = await this.requestToken(
        new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: this.token.refreshToken,
        }),
      );
    } catch (error) {
      if (error instanceof UserVisibleError && error.code === "SPOTIFY_AUTH_FAILED") {
        // A rejected refresh token cannot recover by polling every few seconds.
        this.token = undefined;
      }
      throw error;
    }
    const refreshToken = response.refresh_token ?? this.token.refreshToken;
    this.token = toStoredToken(response, refreshToken, this.now());
    await this.tokenStore.save(this.token);
    return this.token.accessToken;
  }

  private async requestToken(body: URLSearchParams): Promise<TokenResponse> {
    let permit: SpotifyRequestPermit;
    try {
      permit = this.resilience.beforeRequest();
    } catch (error) {
      if (error instanceof SpotifyRequestBlockedError) {
        throw availabilityError(error);
      }
      throw error;
    }

    let response: AxiosResponse<Partial<TokenResponse>>;
    this.metrics.increment("upstreamRequestsTotal");
    try {
      response = await axios.post<Partial<TokenResponse>>(`${SPOTIFY_ACCOUNTS}/api/token`, body.toString(), {
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
          ...(this.proxy ? { Connection: "close" } : {}),
        },
        proxy: this.proxy,
        ...(this.proxyHttpAgent ? { httpAgent: this.proxyHttpAgent } : {}),
        ...(this.proxyHttpsAgent ? { httpsAgent: this.proxyHttpsAgent } : {}),
        timeout: 15_000,
        validateStatus: () => true,
      });
    } catch {
      this.resilience.recordTransportFailure(permit, {
        method: "POST",
        endpoint: "/api/token",
        errorCode: "NETWORK",
      });
      throw new UserVisibleError("无法连接 Spotify 授权服务，请检查网络。", "SPOTIFY_AUTH_NETWORK");
    }
    this.metrics.increment("upstreamResponsesTotal");

    if (response.status >= 500) {
      this.resilience.recordTransportFailure(permit, {
        method: "POST",
        endpoint: "/api/token",
        errorCode: `HTTP_${response.status}`,
      });
      throw new UserVisibleError("无法连接 Spotify 授权服务，请检查网络。", "SPOTIFY_AUTH_NETWORK");
    }

    if (response.status === 429) {
      const retryAfter = headerValue(response.headers["retry-after"]);
      this.resilience.recordTransportResponse(permit);
      this.resilience.recordRateLimit(parseRetryAfterMilliseconds(retryAfter, this.now()));
      throwSpotifyApiError(response.status, undefined, retryAfter);
    }

    if (response.status < 200 || response.status >= 300) {
      this.resilience.recordTransportResponse(permit);
      this.logger.error({
        timestamp: new Date(this.now()).toISOString(),
        eventCode: "SPOTIFY_OAUTH_FAILURE",
        status: response.status,
      });
      throw new UserVisibleError(
        "Spotify 授权已失效或应用凭证不正确，请管理员重新打开本地授权页。",
        "SPOTIFY_AUTH_FAILED",
      );
    }

    const value = response.data;
    if (!value.access_token || !value.token_type || !value.expires_in) {
      this.resilience.recordTransportFailure(permit, {
        method: "POST",
        endpoint: "/api/token",
        errorCode: "BAD_TOKEN_RESPONSE",
      });
      throw new UserVisibleError("Spotify 返回了无法识别的授权结果。", "SPOTIFY_BAD_TOKEN_RESPONSE");
    }
    this.resilience.recordTransportResponse(permit);
    return value as TokenResponse;
  }
}

export function parseSpotifyTrackId(input: string): string | undefined {
  return parseSpotifyTrackReference(input) ?? undefined;
}

function withDevice(path: string, device: SpotifyDevice): string {
  if (!device.id) return path;
  return `${path}?${new URLSearchParams({ device_id: device.id }).toString()}`;
}

function toStoredToken(response: TokenResponse, refreshToken: string, now: number): StoredSpotifyToken {
  return {
    accessToken: response.access_token,
    refreshToken,
    expiresAt: now + response.expires_in * 1_000,
    scope: response.scope ?? OAUTH_SCOPES.join(" "),
    tokenType: response.token_type,
  };
}

function throwSpotifyApiError(status: number, _detail: unknown, retryAfter?: string): never {
  if (status === 401) {
    throw new UserVisibleError("Spotify 授权已失效，请管理员重新连接账号。", "SPOTIFY_UNAUTHORIZED");
  }
  if (status === 403) {
    throw new UserVisibleError(
      "Spotify 拒绝了播放器操作。请确认 Premium 状态、应用授权和账号地区。",
      "SPOTIFY_FORBIDDEN",
    );
  }
  if (status === 404) {
    throw new UserVisibleError("Spotify 没有找到活跃播放器；请打开桌面端并先手动播放一次。", "SPOTIFY_PLAYER_NOT_FOUND");
  }
  if (status === 429) {
    throw new UserVisibleError(
      `Spotify 请求太频繁，请${retryAfter ? `等待 ${retryAfter} 秒后` : "稍后"}再试。`,
      "SPOTIFY_RATE_LIMITED",
    );
  }
  throw new UserVisibleError(
    `Spotify 操作失败（HTTP ${status}）。`,
    "SPOTIFY_API_ERROR",
  );
}

function toAxiosProxyConfig(proxyUrl: string | undefined): AxiosProxyConfig | false {
  if (!proxyUrl) return false;
  const url = new URL(proxyUrl);
  const auth = url.username
    ? {
        username: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
      }
    : undefined;
  return {
    protocol: url.protocol.slice(0, -1),
    host: url.hostname,
    port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
    auth,
  };
}

function headerValue(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
}

function availabilityError(error: SpotifyRequestBlockedError): UserVisibleError {
  if (error.reason === "rate_limited") {
    return new UserVisibleError(
      `Spotify 请求受到限流保护，请在 ${new Date(error.retryAt).toISOString()} 后再试。`,
      "SPOTIFY_RATE_LIMITED",
    );
  }
  return new UserVisibleError(
    "Spotify 暂时不可用，系统正在自动重试。",
    "SPOTIFY_NETWORK",
  );
}

function spotifyUpstreamError(status: number): UserVisibleError {
  return new UserVisibleError(
    `Spotify 服务暂时不可用（HTTP ${status}），系统会自动重试。`,
    "SPOTIFY_UPSTREAM_UNAVAILABLE",
  );
}

function spotifyNetworkError(usesProxy: boolean): UserVisibleError {
  const message = usesProxy
    ? "无法通过本机代理连接 Spotify。请确认代理程序正在运行，并稍后重试。"
    : "无法连接 Spotify，请检查这台电脑的网络。";
  return new UserVisibleError(message, "SPOTIFY_NETWORK");
}

function networkErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if ("code" in error && typeof error.code === "string") return safeErrorCode(error.code);
  const cause = "cause" in error ? error.cause : undefined;
  if (cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string") {
    return safeErrorCode(cause.code);
  }
  return undefined;
}

function safeErrorCode(value: string): string | undefined {
  return /^[A-Z0-9_-]{1,40}$/i.test(value) ? value : undefined;
}

function randomRetryDelay(random: () => number): number {
  const sample = random();
  const normalized = Number.isFinite(sample) ? Math.max(0, Math.min(0.999_999, sample)) : 0;
  return READ_REQUEST_RETRY_MIN_DELAY_MS + Math.floor(
    normalized * (READ_REQUEST_RETRY_MAX_DELAY_MS - READ_REQUEST_RETRY_MIN_DELAY_MS + 1),
  );
}

function parseRetryAfterMilliseconds(value: string | undefined, now: number): number {
  if (value) {
    const seconds = Number(value.trim());
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000);

    const at = Date.parse(value);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  // Spotify normally sends Retry-After. A conservative fallback avoids a storm
  // if an intermediary strips the header.
  return 60_000;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
