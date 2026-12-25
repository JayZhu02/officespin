import type {
  AdminSettingsResponse,
  ChatPlatformId,
  ApiErrorResponse,
  DevicesResponse,
  LeaderboardPeriod,
  LeaderboardResponse,
  LyricsResponse,
  OfficeAutomationSettings,
  PlayerAction,
  PlayerResponse,
  QueueAddResponse,
  QueuePlaylistResponse,
  QueueView,
  RequestHistoryResponse,
  SearchTracksResponse,
  TestChatPlatformRequest,
  TestChatPlatformResponse,
  UpdateAdminSettingsRequest,
} from "./types";
import { decodeJukeboxSnapshot } from "./snapshot-codec";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = "HTTP_ERROR") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");

  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
  });

  if (!response.ok) {
    const body = await readJson<ApiErrorResponse>(response);
    throw new ApiError(
      body?.message ?? `请求失败（${response.status}）`,
      response.status,
      body?.error,
    );
  }

  if (response.status === 204) return undefined as T;

  const body = await readJson<T>(response);
  if (body === null) {
    throw new ApiError("服务返回了无法识别的数据", response.status, "INVALID_RESPONSE");
  }
  return body;
}

async function readJson<T>(response: Response): Promise<T | null> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export const jukeboxApi = {
  async getSnapshot(signal?: AbortSignal) {
    const body = await request<unknown>("/api/snapshot", { signal });
    return decodeJukeboxSnapshot(body);
  },

  getPlayer(signal?: AbortSignal) {
    return request<PlayerResponse>("/api/player", { signal });
  },

  getQueue(signal?: AbortSignal) {
    return request<QueueView>("/api/queue", { signal });
  },

  getDevices(signal?: AbortSignal) {
    return request<DevicesResponse>("/api/devices", { signal });
  },

  runAction(action: PlayerAction) {
    return request<void>("/api/player/actions", {
      method: "POST",
      body: JSON.stringify({ action }),
    });
  },

  setVolume(volumePercent: number) {
    return request<void>("/api/player/volume", {
      method: "PUT",
      body: JSON.stringify({ volumePercent }),
    });
  },

  seek(positionMs: number) {
    return request<void>("/api/player/seek", {
      method: "PUT",
      body: JSON.stringify({ positionMs: Math.max(0, Math.round(positionMs)) }),
    });
  },

  selectDevice(deviceId: string, play: boolean) {
    return request<void>("/api/player/device", {
      method: "PUT",
      body: JSON.stringify({ deviceId, play }),
    });
  },

  searchTracks(query: string, signal?: AbortSignal) {
    return request<SearchTracksResponse>(
      `/api/search?q=${encodeURIComponent(query)}`,
      { signal },
    );
  },

  addToQueue(uri: string, requestedByName?: string) {
    const payload = requestedByName?.trim()
      ? { uri, requestedByName: requestedByName.trim() }
      : { uri };
    return request<QueueAddResponse>("/api/queue/add", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  getHistory(limit = 20, signal?: AbortSignal) {
    return request<RequestHistoryResponse>(
      `/api/history?limit=${encodeURIComponent(String(limit))}`,
      { signal },
    );
  },

  getLeaderboard(limit = 8, period: LeaderboardPeriod = "all", signal?: AbortSignal) {
    return request<LeaderboardResponse>(
      `/api/leaderboard?limit=${encodeURIComponent(String(limit))}&period=${encodeURIComponent(period)}`,
      { signal },
    );
  },

  queueRandom(requestedByName?: string) {
    const payload = requestedByName?.trim()
      ? { requestedByName: requestedByName.trim() }
      : {};
    return request<QueueAddResponse>("/api/queue/random", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  queuePlaylist(query: string, requestedByName?: string) {
    const payload = requestedByName?.trim()
      ? { query, requestedByName: requestedByName.trim() }
      : { query };
    return request<QueuePlaylistResponse>("/api/queue/playlist", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  getLyrics(
    trackName: string,
    artistName: string,
    durationMs?: number,
    signal?: AbortSignal,
  ) {
    const params = new URLSearchParams({
      trackName,
      artistName,
      ...(durationMs && durationMs > 0 ? { durationMs: String(Math.round(durationMs)) } : {}),
    });
    return request<LyricsResponse>(`/api/lyrics?${params.toString()}`, { signal });
  },
};

export const adminApi = {
  getAutomation(signal?: AbortSignal) {
    return request<OfficeAutomationSettings>("/api/automation", { signal });
  },

  updateAutomation(payload: OfficeAutomationSettings) {
    return request<OfficeAutomationSettings>("/api/automation", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },
  getSettings(signal?: AbortSignal) {
    return request<AdminSettingsResponse>("/api/admin/settings", { signal });
  },

  updateSettings(payload: UpdateAdminSettingsRequest) {
    return request<AdminSettingsResponse>("/api/admin/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  testChatPlatform(platform: ChatPlatformId, payload: TestChatPlatformRequest) {
    return request<TestChatPlatformResponse>(
      `/api/admin/chat-platforms/${platform}/test`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  activateChatPlatform(platform: ChatPlatformId, revision: number) {
    return request<AdminSettingsResponse>(
      `/api/admin/chat-platforms/${platform}/activate`,
      {
        method: "POST",
        body: JSON.stringify({ revision }),
      },
    );
  },
};
