import axios, { type AxiosProxyConfig, type AxiosResponse } from "axios";

import type { AppConfig } from "./config.js";
import { UserVisibleError } from "./errors.js";
import type {
  SpotifyDevice,
  SpotifyPlaybackState,
  SpotifyQueue,
  SpotifyTrack,
} from "./spotify-types.js";
import { SpotifyTokenStore, type StoredSpotifyToken } from "./token-store.js";

const SPOTIFY_API = "https://api.spotify.com/v1";
const SPOTIFY_ACCOUNTS = "https://accounts.spotify.com";
const READ_REQUEST_ATTEMPTS = 2;
const READ_REQUEST_RETRY_DELAY_MS = 300;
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

export class SpotifyClient {
  private token?: StoredSpotifyToken;
  private refreshPromise?: Promise<string>;
  private selectedDeviceId?: string;
  private readonly proxy: AxiosProxyConfig | false;

  constructor(
    private readonly config: AppConfig["spotify"],
    private readonly tokenStore: SpotifyTokenStore,
  ) {
    this.proxy = toAxiosProxyConfig(config.proxyUrl);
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

    this.token = toStoredToken(response, response.refresh_token);
    await this.tokenStore.save(this.token);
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

  async addToQueue(track: SpotifyTrack): Promise<SpotifyDevice> {
    const device = await this.resolveTargetDevice();
    const params = new URLSearchParams({ uri: track.uri });
    if (device.id) params.set("device_id", device.id);
    await this.api<void>(`/me/player/queue?${params.toString()}`, { method: "POST" });
    return device;
  }

  async getPlaybackState(): Promise<SpotifyPlaybackState | undefined> {
    return this.api<SpotifyPlaybackState>("/me/player");
  }

  async getQueue(): Promise<SpotifyQueue> {
    return (
      (await this.api<SpotifyQueue>("/me/player/queue")) ?? {
        currently_playing: null,
        queue: [],
      }
    );
  }

  async getDevices(): Promise<SpotifyDevice[]> {
    const response = await this.api<DevicesResponse>("/me/player/devices");
    return response?.devices ?? [];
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
    return selected;
  }

  async skipToNext(): Promise<void> {
    const device = await this.resolveTargetDevice();
    await this.api<void>(withDevice("/me/player/next", device), { method: "POST" });
  }

  async skipToPrevious(): Promise<void> {
    const device = await this.resolveTargetDevice();
    await this.api<void>(withDevice("/me/player/previous", device), { method: "POST" });
  }

  async pause(): Promise<void> {
    const device = await this.resolveTargetDevice();
    await this.api<void>(withDevice("/me/player/pause", device), { method: "PUT" });
  }

  async resume(): Promise<void> {
    const device = await this.resolveTargetDevice();
    await this.api<void>(withDevice("/me/player/play", device), { method: "PUT" });
  }

  async setVolume(volumePercent: number): Promise<void> {
    const device = await this.resolveTargetDevice();
    const params = new URLSearchParams({ volume_percent: String(volumePercent) });
    if (device.id) params.set("device_id", device.id);
    await this.api<void>(`/me/player/volume?${params.toString()}`, { method: "PUT" });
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
    const accessToken = await this.getAccessToken();
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${accessToken}`);
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");

    const method = (init.method ?? "GET").toUpperCase();
    const attempts = method === "GET" || method === "HEAD" ? READ_REQUEST_ATTEMPTS : 1;
    let response: AxiosResponse<T> | undefined;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        response = await axios.request<T>({
          url: `${SPOTIFY_API}${path}`,
          method,
          headers: Object.fromEntries(headers.entries()),
          data: init.body,
          proxy: this.proxy,
          timeout: 15_000,
          validateStatus: () => true,
        });
        break;
      } catch (error) {
        console.error("Spotify API 网络请求失败", {
          method,
          endpoint: path.split("?", 1)[0],
          attempt,
          attempts,
          ...networkErrorDetails(error),
        });
        if (attempt >= attempts) {
          const message = this.proxy
            ? "无法通过本机代理连接 Spotify。请确认代理程序正在运行，并稍后重试。"
            : "无法连接 Spotify，请检查这台电脑的网络。";
          throw new UserVisibleError(message, "SPOTIFY_NETWORK", { cause: error });
        }
        await delay(READ_REQUEST_RETRY_DELAY_MS);
      }
    }

    if (!response) throw new Error("Spotify API request completed without a response");
    if (response.status === 401 && retryAfterRefresh) {
      await this.getAccessToken(true);
      return this.api<T>(path, init, false);
    }
    if (response.status < 200 || response.status >= 300) {
      throwSpotifyApiError(response.status, response.data, headerValue(response.headers["retry-after"]));
    }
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

    if (!forceRefresh && this.token.expiresAt - Date.now() > 60_000) return this.token.accessToken;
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

    const response = await this.requestToken(
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: this.token.refreshToken,
      }),
    );
    const refreshToken = response.refresh_token ?? this.token.refreshToken;
    this.token = toStoredToken(response, refreshToken);
    await this.tokenStore.save(this.token);
    return this.token.accessToken;
  }

  private async requestToken(body: URLSearchParams): Promise<TokenResponse> {
    let response: AxiosResponse<Partial<TokenResponse>>;
    try {
      response = await axios.post<Partial<TokenResponse>>(`${SPOTIFY_ACCOUNTS}/api/token`, body.toString(), {
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        proxy: this.proxy,
        timeout: 15_000,
        validateStatus: () => true,
      });
    } catch (error) {
      throw new UserVisibleError("无法连接 Spotify 授权服务，请检查网络。", "SPOTIFY_AUTH_NETWORK", { cause: error });
    }

    if (response.status < 200 || response.status >= 300) {
      console.error("Spotify OAuth 失败", response.status, response.data);
      throw new UserVisibleError(
        "Spotify 授权已失效或应用凭证不正确，请管理员重新打开本地授权页。",
        "SPOTIFY_AUTH_FAILED",
      );
    }

    const value = response.data;
    if (!value.access_token || !value.token_type || !value.expires_in) {
      throw new UserVisibleError("Spotify 返回了无法识别的授权结果。", "SPOTIFY_BAD_TOKEN_RESPONSE");
    }
    return value as TokenResponse;
  }
}

export function parseSpotifyTrackId(input: string): string | undefined {
  const uriMatch = input.match(/(?:^|\s)spotify:track:([A-Za-z0-9]{10,32})(?:\s|$)/i);
  if (uriMatch?.[1]) return uriMatch[1];

  try {
    const url = new URL(input);
    if (url.hostname !== "open.spotify.com") return undefined;
    const parts = url.pathname.split("/").filter(Boolean);
    const trackIndex = parts.findIndex((part) => part === "track");
    const id = trackIndex >= 0 ? parts[trackIndex + 1] : undefined;
    return id && /^[A-Za-z0-9]{10,32}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

function withDevice(path: string, device: SpotifyDevice): string {
  if (!device.id) return path;
  return `${path}?${new URLSearchParams({ device_id: device.id }).toString()}`;
}

function toStoredToken(response: TokenResponse, refreshToken: string): StoredSpotifyToken {
  return {
    accessToken: response.access_token,
    refreshToken,
    expiresAt: Date.now() + response.expires_in * 1_000,
    scope: response.scope ?? OAUTH_SCOPES.join(" "),
    tokenType: response.token_type,
  };
}

function throwSpotifyApiError(status: number, detail: unknown, retryAfter?: string): never {
  const apiMessage = extractApiMessage(detail);
  console.error("Spotify API 失败", status, detail);

  if (status === 401) {
    throw new UserVisibleError("Spotify 授权已失效，请管理员重新连接账号。", "SPOTIFY_UNAUTHORIZED");
  }
  if (status === 403) {
    throw new UserVisibleError(
      `Spotify 拒绝了播放器操作。请确认 Premium 状态、应用授权和账号地区。${apiMessage ? `（${apiMessage}）` : ""}`,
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
    `Spotify 操作失败（HTTP ${status}${apiMessage ? `：${apiMessage}` : ""}）。`,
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

function extractApiMessage(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.error === "string") return record.error;
  if (record.error && typeof record.error === "object") {
    const nested = record.error as Record<string, unknown>;
    if (typeof nested.message === "string") return nested.message;
    if (typeof nested.reason === "string") return nested.reason;
  }
  return typeof record.error_description === "string" ? record.error_description : undefined;
}

function networkErrorDetails(error: unknown): { code?: string; message: string; causeCode?: string } {
  if (!(error instanceof Error)) return { message: String(error) };
  const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
  const cause = error.cause;
  const causeCode =
    cause && typeof cause === "object" && "code" in cause && typeof cause.code === "string"
      ? cause.code
      : undefined;
  return { code, message: error.message, causeCode };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
