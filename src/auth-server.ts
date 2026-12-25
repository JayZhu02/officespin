import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  AdminSettingsRequestError,
  type AdminSettingsService,
} from "./admin-settings-service.js";
import type {
  ActiveChatPlatformState,
  ChatPlatformStatusView,
} from "./chat-platform-runtime.js";
import { formatChineseArtistsList } from "./chinese-music-matching.js";
import type { AppConfig } from "./config.js";
import type {
  DevicesResponse,
  LeaderboardResponse,
  PlayerAction,
  PlayerResponse,
  QueueAddResponse,
  QueuePlaylistResponse,
  QueueView,
  RequestHistoryResponse,
  RuntimeInfoView,
  SearchTrackItemView,
  SearchTracksResponse,
  SpotifyRuntimeMetricsView,
  StorageHealthView,
  SyncState,
} from "./control-api.js";
import type { DingTalkConnectionState } from "./dingtalk-bot.js";
import {
  SecretProtectionError,
  SecretStoreError,
} from "./dpapi-secret-store.js";
import { UserVisibleError } from "./errors.js";
import type { JukeboxService } from "./jukebox-service.js";
import { LyricsService } from "./lyrics-service.js";
import { providerLabel } from "./music-catalog-router.js";
import {
  AutomationValidationError,
  type OfficeAutomationStore,
} from "./office-automation.js";
import { toDeviceViews, toPlaybackView, toQueueView } from "./player-view.js";
import type { RequestLedger } from "./request-ledger.js";
import {
  botConnectionView,
  JukeboxSnapshotService,
  selectEffectiveDeviceId,
  syncStateView,
} from "./snapshot-service.js";
import type { SpotifyClient } from "./spotify-client.js";
import {
  SettingsRevisionConflictError,
  SettingsStoreError,
} from "./settings-store.js";
import { RuntimeSettingsValidationError } from "./runtime-settings.js";

const STATE_COOKIE = "spotify_oauth_state";
const STATE_TTL_MS = 10 * 60 * 1_000;
const MAX_JSON_BODY_BYTES = 8 * 1_024;
const MAX_OAUTH_STATES = 256;

export type ControlSpotifyClient = Pick<
  SpotifyClient,
  | "isAuthorized"
  | "createAuthorizationUrl"
  | "exchangeAuthorizationCode"
  | "getPlaybackState"
  | "getQueue"
  | "getDevices"
  | "getSelectedDeviceId"
  | "resume"
  | "pause"
  | "skipToNext"
  | "skipToPrevious"
  | "setVolume"
  | "selectDevice"
> & Partial<Pick<SpotifyClient, "getRuntimeMetrics" | "getSyncState" | "seekToPosition">> & {
  isConfigured?(): boolean;
};

export interface AuthServerOptions {
  /** Override the build output directory, primarily for integration tests. */
  webRoot?: string;
  /** Port 0 is supported so integration tests can request an ephemeral port. */
  port?: number;
  host?: string;
  /** Optional local request history used for conservative queue attribution. */
  requestLedger?: Pick<RequestLedger, "matchQueueRequests">
    & Partial<Pick<RequestLedger, "getStorageHealth" | "matchTrackRequest" | "getRecentHistory" | "getLeaderboard">>;
  /** Optional jukebox service enabling in-browser search and queue-add endpoints. */
  jukebox?: Pick<JukeboxService, "searchTracksForWeb" | "queueTrackForWeb">
    & Partial<Pick<JukeboxService, "queueRandomForWeb" | "queuePlaylistForWeb">>;
  /** Read lazily so health reflects the live SDK-owned reconnect state. */
  getDingTalkState?: () => DingTalkConnectionState;
  getChatState?: () => ActiveChatPlatformState | undefined;
  getChatPlatformStates?: () => ChatPlatformStatusView[];
  adminSettings?: Pick<
    AdminSettingsService,
    "getSettings" | "updateSettings" | "testChatPlatform" | "activateChatPlatform"
  >;
  /** Optional lyrics resolver powering GET /api/lyrics. */
  lyricsService?: Pick<LyricsService, "lookup">;
  /** Optional office automation settings store powering GET/PUT /api/automation. */
  automationStore?: Pick<OfficeAutomationStore, "getSettings" | "updateSettings">;
  /** Stable process metadata for health and local release diagnostics. */
  runtime?: Pick<RuntimeInfoView, "releaseId" | "startedAt" | "pid">;
  /** Primarily useful for deterministic health and snapshot tests. */
  now?: () => number;
}

export interface AuthServerAddress {
  host: string;
  port: number;
  url: string;
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = "BAD_REQUEST",
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export class AuthServer {
  private readonly callbackPath: string;
  private readonly secureCookie: boolean;
  private readonly webRoot: string;
  private readonly host: string;
  private readonly port: number;
  private readonly trustedHostnames: ReadonlySet<string>;
  private readonly requestLedger?: AuthServerOptions["requestLedger"];
  private readonly jukebox?: AuthServerOptions["jukebox"];
  private readonly getDingTalkState?: () => DingTalkConnectionState;
  private readonly getChatState?: () => ActiveChatPlatformState | undefined;
  private readonly getChatPlatformStates?: () => ChatPlatformStatusView[];
  private readonly adminSettings?: AuthServerOptions["adminSettings"];
  private readonly lyricsService: Pick<LyricsService, "lookup">;
  private readonly automationStore?: AuthServerOptions["automationStore"];
  private readonly runtime: Pick<RuntimeInfoView, "releaseId" | "startedAt" | "pid">;
  private readonly now: () => number;
  private readonly snapshotService: JukeboxSnapshotService;
  private readonly oauthStates = new Map<string, number>();
  private server?: Server;
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;

  constructor(
    private readonly config: AppConfig,
    private readonly spotify: ControlSpotifyClient,
    options: AuthServerOptions = {},
  ) {
    const redirectUri = new URL(config.spotify.redirectUri);
    this.callbackPath = redirectUri.pathname;
    this.secureCookie = redirectUri.protocol === "https:";
    this.host = normalizeListenHost(options.host ?? config.server.host);
    this.port = options.port ?? config.server.port;
    this.requestLedger = options.requestLedger;
    this.jukebox = options.jukebox;
    this.getDingTalkState = options.getDingTalkState;
    this.getChatState = options.getChatState;
    this.getChatPlatformStates = options.getChatPlatformStates;
    this.adminSettings = options.adminSettings;
    this.lyricsService = options.lyricsService
      ?? new LyricsService({ proxyUrl: () => this.config.spotify.proxyUrl });
    this.automationStore = options.automationStore;
    this.now = options.now ?? Date.now;
    this.snapshotService = new JukeboxSnapshotService(spotify, {
      configuredDeviceName: config.spotify.deviceName,
      requestHistory: options.requestLedger,
      getDingTalkState: options.getDingTalkState,
      getChatState: options.getChatState,
      now: this.now,
    });
    this.runtime = options.runtime ?? {
      releaseId: config.runtime?.releaseId ?? "dev",
      startedAt: new Date(this.now()).toISOString(),
      pid: process.pid,
    };
    this.trustedHostnames = new Set([
      this.host,
      normalizeListenHost(redirectUri.hostname),
    ]);

    const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
    const parentDirectory = path.dirname(moduleDirectory);
    const projectRoot = path.basename(parentDirectory) === "dist"
      ? path.dirname(parentDirectory)
      : parentDirectory;
    this.webRoot = path.resolve(options.webRoot ?? path.join(projectRoot, "web-dist"));
    if (!Number.isInteger(this.port) || this.port < 0 || this.port > 65_535) {
      throw new Error("控制台端口必须是 0 到 65535 之间的整数。");
    }
  }

  getAddress(): AuthServerAddress | undefined {
    const address = this.server?.address();
    if (!address || typeof address === "string") return undefined;
    const host = address.address;
    const displayHost = host.includes(":") ? `[${host}]` : host;
    return { host, port: address.port, url: `http://${displayHost}:${address.port}` };
  }

  async start(): Promise<void> {
    if (this.stopPromise) await this.stopPromise;
    if (this.server?.listening) return;
    if (this.startPromise) return this.startPromise;
    assertLoopbackHost(this.host);

    const server = createServer((request, response) => {
      void this.handleRequest(request, response).catch((error: unknown) => {
        if (response.headersSent) {
          response.destroy(error instanceof Error ? error : undefined);
          return;
        }

        if ((request.url ?? "").startsWith("/api/")) {
          if (!request.complete) request.resume();
          sendApiError(response, error);
          return;
        }

        if (error instanceof HttpError) {
          sendHtml(
            response,
            error.status,
            page("请求无法处理", error.message),
            undefined,
            request.method === "HEAD",
          );
          return;
        }

        console.error("本地 HTTP 服务处理请求失败", safeServerErrorCode(error));
        sendHtml(response, 500, page("服务出错", "本地控制台暂时无法处理请求，请稍后重试。"));
      });
    });

    server.on("clientError", (_error, socket) => {
      if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    });

    this.server = server;
    const startPromise = new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off("listening", onListening);
        if (this.server === server) this.server = undefined;
        reject(error);
      };
      const onListening = (): void => {
        server.off("error", onError);
        const address = server.address();
        try {
          if (address && typeof address !== "string") {
            assertLoopbackHost(normalizeListenHost(address.address));
          }
          resolve();
        } catch (error) {
          if (this.server === server) this.server = undefined;
          server.close(() => reject(error));
        }
      };

      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.port, this.host);
    });

    this.startPromise = startPromise;
    try {
      await startPromise;
    } finally {
      if (this.startPromise === startPromise) this.startPromise = undefined;
    }
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;

    const stopPromise = this.stopServer();
    this.stopPromise = stopPromise;
    try {
      await stopPromise;
    } finally {
      if (this.stopPromise === stopPromise) this.stopPromise = undefined;
    }
  }

  private async stopServer(): Promise<void> {
    if (this.startPromise) {
      try {
        await this.startPromise;
      } catch {
        return;
      }
    }

    const server = this.server;
    if (!server) return;
    this.server = undefined;

    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    this.oauthStates.clear();
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    assertTrustedHost(request, this.trustedHostnames);

    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://jukebox.local");
    } catch {
      throw new HttpError(400, "请求地址无法识别。", "INVALID_URL");
    }

    if (url.pathname.startsWith("/api/")) {
      await this.handleApiRequest(request, response, url);
      return;
    }

    if (url.pathname === "/health") {
      requireMethod(request, response, ["GET"]);
      const spotifyAuthorized = this.spotify.isAuthorized();
      const spotifySync = syncStateView(this.spotify, this.now);
      const activeChat = this.getChatState?.();
      const dingtalk = activeChat?.platform === "dingtalk"
        ? botConnectionView(() => activeChat.state, "dingtalk")
        : botConnectionView(this.getDingTalkState, "dingtalk");
      const feishu = activeChat?.platform === "feishu"
        ? botConnectionView(() => activeChat.state, "feishu")
        : null;
      const wecom = activeChat?.platform === "wecom"
        ? botConnectionView(() => activeChat.state, "wecom")
        : null;
      const runtimeChatPlatforms = this.getChatPlatformStates?.();
      const chatPlatforms = runtimeChatPlatforms?.map((entry) => ({
        platform: entry.platform,
        connected: entry.connected,
        reconnecting: entry.reconnecting,
        queuedMessages: entry.queuedMessages,
        droppedMessages: entry.droppedMessages,
        status: entry.status,
      })) ?? [dingtalk, feishu, wecom].filter((entry) => entry !== null);
      const storage = storageHealthFor(this.requestLedger);
      const degraded = !spotifyAuthorized
        || syncIsDependencyDegraded(spotifySync)
        || Boolean(
          runtimeChatPlatforms
            ? (
                !runtimeChatPlatforms.some((entry) => entry.active)
                || runtimeChatPlatforms.some(
                  (entry) => entry.active && (!entry.connected || entry.reconnecting),
                )
              )
            : chatPlatforms.some((entry) => !entry.connected || entry.reconnecting)
        )
        || storage.status === "degraded";
      sendJson(response, 200, {
        ok: true,
        status: degraded ? "degraded" : "ok",
        spotifyAuthorized,
        spotify: {
          authorized: spotifyAuthorized,
          status: spotifySync.status,
          lastSuccessfulAt: spotifySync.lastSuccessfulAt,
          staleResources: spotifySync.staleResources,
          nextCheckAt: spotifySync.nextCheckAt,
          nextRetryAt: spotifySync.nextRetryAt,
          consecutiveFailures: spotifySync.consecutiveFailures,
          metrics: runtimeMetricsFor(this.spotify),
        },
        dingtalk,
        feishu,
        wecom,
        chatPlatforms,
        storage,
        runtime: {
          ...this.runtime,
          uptimeSeconds: Math.max(
            0,
            Math.floor((this.now() - Date.parse(this.runtime.startedAt)) / 1_000),
          ),
        },
        timestamp: new Date(this.now()).toISOString(),
      });
      return;
    }

    if (url.pathname === "/auth/spotify") {
      requireMethod(request, response, ["GET"]);
      if (this.spotify.isConfigured?.() === false) {
        sendHtml(
          response,
          409,
          page(
            "请先配置 Spotify",
            "请先在本机设置页填写 Spotify Client ID 和 Client Secret，再发起授权。",
            '<p><a class="button" href="/settings">打开设置</a></p>',
          ),
        );
        return;
      }
      this.beginSpotifyAuthorization(response);
      return;
    }

    if (url.pathname === this.callbackPath) {
      requireMethod(request, response, ["GET"]);
      await this.finishSpotifyAuthorization(request, response, url);
      return;
    }

    if (request.method === "GET" || request.method === "HEAD") {
      await this.serveWebAsset(request, response, url.pathname);
      return;
    }

    response.setHeader("Allow", "GET, HEAD");
    sendHtml(response, 405, page("不支持的请求", "这里不接受这种请求方式。"));
  }

  private async handleApiRequest(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> {
    if (url.pathname === "/api/admin/settings" && this.adminSettings) {
      requireApiMethod(request, response, ["GET", "PUT"]);
      if (request.method === "GET") {
        sendJson(response, 200, await this.adminSettings.getSettings());
        return;
      }
      assertSameOrigin(request);
      const body = await readJsonObject(request);
      sendJson(response, 200, await this.adminSettings.updateSettings(body));
      return;
    }

    const chatAdminRoute = /^\/api\/admin\/chat-platforms\/(dingtalk|feishu|wecom)\/(test|activate)$/.exec(
      url.pathname,
    );
    if (chatAdminRoute && this.adminSettings) {
      requireApiMethod(request, response, ["POST"]);
      assertSameOrigin(request);
      const platform = chatAdminRoute[1] as "dingtalk" | "feishu" | "wecom";
      const action = chatAdminRoute[2];
      const body = await readJsonObject(request);
      if (action === "test") {
        sendJson(response, 200, await this.adminSettings.testChatPlatform(platform, body));
      } else {
        sendJson(response, 200, await this.adminSettings.activateChatPlatform(platform, body));
      }
      return;
    }

    if (url.pathname === "/api/snapshot") {
      requireApiMethod(request, response, ["GET"]);
      sendJson(response, 200, await this.snapshotService.getSnapshot());
      return;
    }

    if (url.pathname === "/api/player") {
      requireApiMethod(request, response, ["GET"]);
      if (!this.spotify.isAuthorized()) {
        const result: PlayerResponse = {
          authorized: false,
          playback: null,
          selectedDeviceId: null,
        };
        sendJson(response, 200, result);
        return;
      }

      const selectedDeviceId = this.spotify.getSelectedDeviceId() ?? null;
      const playback = await this.spotify.getPlaybackState();
      const attribution = playback?.item
        ? this.requestLedger?.matchTrackRequest?.(playback.item) ?? null
        : null;
      const result: PlayerResponse = {
        authorized: true,
        playback: toPlaybackView(playback, selectedDeviceId, attribution),
        selectedDeviceId,
      };
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === "/api/queue") {
      requireApiMethod(request, response, ["GET"]);
      if (!this.spotify.isAuthorized()) {
        const result: QueueView = toQueueView();
        sendJson(response, 200, result);
        return;
      }
      const queue = await this.spotify.getQueue();
      const result: QueueView = this.snapshotService.queueView(queue);
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === "/api/history") {
      requireApiMethod(request, response, ["GET"]);
      const rawLimit = url.searchParams.get("limit");
      const parsedLimit = rawLimit === null ? 20 : Number(rawLimit);
      const limit = Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 50
        ? parsedLimit
        : 20;
      const records = this.requestLedger?.getRecentHistory?.(limit, this.now()) ?? [];
      const result: RequestHistoryResponse = {
        items: records.map((record) => ({
          trackUri: record.trackUri,
          trackName: record.trackName,
          artists: formatChineseArtistsList(record.artists),
          requestedByName: record.requestedByName,
          requestedAt: new Date(record.requestedAt).toISOString(),
        })),
      };
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === "/api/lyrics") {
      requireApiMethod(request, response, ["GET"]);
      const trackName = (url.searchParams.get("trackName") ?? "").trim();
      const artistName = (url.searchParams.get("artistName") ?? "").trim();
      const rawDuration = url.searchParams.get("durationMs");
      const parsedDuration = rawDuration === null ? undefined : Number(rawDuration);
      if (!trackName || trackName.length > 200 || artistName.length > 200) {
        throw new HttpError(400, "缺少有效的歌曲名称参数。", "INVALID_LYRICS_QUERY");
      }
      const lyrics = await this.lyricsService.lookup({
        trackName,
        artistName,
        durationMs: Number.isFinite(parsedDuration) ? parsedDuration : undefined,
      });
      sendJson(response, 200, lyrics);
      return;
    }

    if (url.pathname === "/api/automation" && this.automationStore) {
      requireApiMethod(request, response, ["GET", "PUT"]);
      if (request.method === "GET") {
        sendJson(response, 200, await this.automationStore.getSettings());
        return;
      }
      assertSameOrigin(request);
      const body = await readJsonObject(request);
      try {
        sendJson(response, 200, await this.automationStore.updateSettings(body));
      } catch (error) {
        if (error instanceof AutomationValidationError) {
          throw new HttpError(400, error.message, error.code);
        }
        throw error;
      }
      return;
    }

    if (url.pathname === "/api/leaderboard") {
      requireApiMethod(request, response, ["GET"]);
      const rawLimit = url.searchParams.get("limit");
      const parsedLimit = rawLimit === null ? 8 : Number(rawLimit);
      const limit = Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 20
        ? parsedLimit
        : 8;
      const rawPeriod = url.searchParams.get("period");
      const period: import("./control-api.js").LeaderboardPeriod =
        rawPeriod === "today" || rawPeriod === "7d" || rawPeriod === "30d" || rawPeriod === "all"
          ? rawPeriod
          : "all";
      const board = this.requestLedger?.getLeaderboard?.(limit, this.now(), period) ?? {
        period,
        sinceAt: null,
        totalRequests: 0,
        topTracks: [],
        topRequesters: [],
      };
      const result: LeaderboardResponse = {
        period: board.period ?? period,
        sinceAt: board.sinceAt !== null && board.sinceAt !== undefined
          ? new Date(board.sinceAt).toISOString()
          : null,
        totalRequests: board.totalRequests,
        topTracks: board.topTracks.map((entry) => ({
          trackUri: entry.trackUri,
          trackName: entry.trackName,
          artists: formatChineseArtistsList(entry.artists),
          count: entry.count,
        })),
        topRequesters: board.topRequesters,
      };
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === "/api/search") {
      requireApiMethod(request, response, ["GET"]);
      assertAuthorized(this.spotify);
      if (!this.jukebox) {
        throw new HttpError(501, "当前服务未启用网页搜歌功能。", "SEARCH_UNAVAILABLE");
      }
      const query = (url.searchParams.get("q") ?? "").trim();
      if (!query || query.length > 200) {
        throw new HttpError(400, "请输入 1 到 200 字的搜索关键词或歌曲链接。", "INVALID_SEARCH_QUERY");
      }
      let items: SearchTrackItemView[] = [];
      try {
        const tracks = await this.jukebox.searchTracksForWeb(query);
        items = tracks.map((track) => ({
          id: track.id,
          uri: track.uri,
          name: track.name,
          artists: formatChineseArtistsList(track.artists),
          album: track.album?.name ?? null,
          imageUrl: track.album?.images?.[0]?.url ?? null,
          durationMs: track.duration_ms,
          externalUrl: track.external_urls?.spotify ?? null,
          explicit: Boolean(track.explicit),
          sourceLabel: track.catalog_source
            ? providerLabel(track.catalog_source.provider)
            : null,
        }));
      } catch (error) {
        if (!(error instanceof UserVisibleError && error.code === "TRACK_NOT_FOUND")) {
          throw error;
        }
      }
      const result: SearchTracksResponse = { query, items };
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === "/api/queue/add") {
      requireApiMethod(request, response, ["POST"]);
      assertAuthorized(this.spotify);
      assertSameOrigin(request);
      if (!this.jukebox) {
        throw new HttpError(501, "当前服务未启用网页点歌功能。", "QUEUE_ADD_UNAVAILABLE");
      }
      const body = await readJsonObject(request);
      const allowedKeys = new Set(["uri", "requestedByName"]);
      for (const key of Object.keys(body)) {
        if (!allowedKeys.has(key)) {
          throw new HttpError(400, "请求参数包含不支持的字段。", "INVALID_PAYLOAD");
        }
      }
      const uri = typeof body.uri === "string" ? body.uri.trim() : "";
      if (!uri || uri.length > 500) {
        throw new HttpError(400, "缺少有效的歌曲链接或 URI。", "INVALID_TRACK_URI");
      }
      let requestedByName: string | undefined;
      if (body.requestedByName !== undefined) {
        if (typeof body.requestedByName !== "string") {
          throw new HttpError(400, "点歌人名称格式无效。", "INVALID_REQUESTER_NAME");
        }
        const trimmed = body.requestedByName.trim();
        if (trimmed.length > 40) {
          throw new HttpError(400, "点歌人名称不能超过 40 个字符。", "INVALID_REQUESTER_NAME");
        }
        requestedByName = trimmed || undefined;
      }
      const queued = await this.jukebox.queueTrackForWeb(uri, requestedByName);
      const artists = formatChineseArtistsList(queued.track.artists);
      const result: QueueAddResponse = {
        ok: true,
        alreadyQueued: queued.alreadyQueued,
        trackName: queued.track.name,
        artists,
        deviceName: queued.deviceName,
        requestedByName: queued.requestedByName ?? null,
        position: queued.position,
        estimatedWaitMs: queued.estimatedWaitMs,
        message: queued.alreadyQueued
          ? `“${queued.track.name}”已在队列中${queued.requestedByName ? `（由 ${queued.requestedByName} 点播）` : ""}`
          : `已将“${queued.track.name}”加入播放队列`,
      };
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === "/api/queue/random") {
      requireApiMethod(request, response, ["POST"]);
      assertAuthorized(this.spotify);
      assertSameOrigin(request);
      if (!this.jukebox?.queueRandomForWeb) {
        throw new HttpError(501, "当前服务未启用随机点歌功能。", "RANDOM_PICK_UNAVAILABLE");
      }
      const body = await readJsonObject(request);
      for (const key of Object.keys(body)) {
        if (key !== "requestedByName") {
          throw new HttpError(400, "请求参数包含不支持的字段。", "INVALID_PAYLOAD");
        }
      }
      const requestedByName = parseOptionalRequesterName(body.requestedByName);
      const queued = await this.jukebox.queueRandomForWeb(requestedByName);
      const artists = formatChineseArtistsList(queued.track.artists);
      const result: QueueAddResponse = {
        ok: true,
        alreadyQueued: queued.alreadyQueued,
        trackName: queued.track.name,
        artists,
        deviceName: queued.deviceName,
        requestedByName: queued.requestedByName ?? null,
        position: queued.position,
        estimatedWaitMs: queued.estimatedWaitMs,
        message: `🎲 随机点播：已将“${queued.track.name}”加入播放队列`,
      };
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === "/api/queue/playlist") {
      requireApiMethod(request, response, ["POST"]);
      assertAuthorized(this.spotify);
      assertSameOrigin(request);
      if (!this.jukebox?.queuePlaylistForWeb) {
        throw new HttpError(501, "当前服务未启用歌单批量点歌功能。", "PLAYLIST_QUEUE_UNAVAILABLE");
      }
      const body = await readJsonObject(request);
      const allowedKeys = new Set(["query", "requestedByName"]);
      for (const key of Object.keys(body)) {
        if (!allowedKeys.has(key)) {
          throw new HttpError(400, "请求参数包含不支持的字段。", "INVALID_PAYLOAD");
        }
      }
      const query = typeof body.query === "string" ? body.query.trim() : "";
      if (!query || query.length > 300) {
        throw new HttpError(400, "请输入 1 到 300 字的场景关键词或 Spotify 歌单链接。", "INVALID_PLAYLIST_QUERY");
      }
      const requestedByName = parseOptionalRequesterName(body.requestedByName);
      const queued = await this.jukebox.queuePlaylistForWeb(query, requestedByName);
      const result: QueuePlaylistResponse = {
        ok: true,
        sourceTitle: queued.sourceTitle,
        tracks: queued.tracks.map((track) => ({
          uri: track.uri,
          name: track.name,
          artists: formatChineseArtistsList(track.artists),
          durationMs: track.duration_ms,
        })),
        skippedCount: queued.skippedCount,
        deviceName: queued.deviceName,
        requestedByName: queued.requestedByName ?? null,
        message: `✨ 已从 ${queued.sourceTitle} 批量加入 ${queued.tracks.length} 首歌曲`,
      };
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === "/api/devices") {
      requireApiMethod(request, response, ["GET"]);
      if (!this.spotify.isAuthorized()) {
        const result: DevicesResponse = { items: [], selectedDeviceId: null };
        sendJson(response, 200, result);
        return;
      }
      const devices = await this.spotify.getDevices();
      const selectedDeviceId = selectEffectiveDeviceId(
        devices,
        this.spotify.getSelectedDeviceId(),
        this.config.spotify.deviceName,
      );
      const result: DevicesResponse = {
        items: toDeviceViews(devices, selectedDeviceId),
        selectedDeviceId,
      };
      sendJson(response, 200, result);
      return;
    }

    if (url.pathname === "/api/player/actions") {
      requireApiMethod(request, response, ["POST"]);
      assertAuthorized(this.spotify);
      assertSameOrigin(request);
      const body = await readJsonObject(request);
      assertExactKeys(body, ["action"]);
      const action = body.action;
      if (!isPlayerAction(action)) {
        throw new HttpError(400, "不支持的播放器操作。", "INVALID_PLAYER_ACTION");
      }
      switch (action) {
        case "play":
          await this.spotify.resume();
          break;
        case "pause":
          await this.spotify.pause();
          break;
        case "next":
          await this.spotify.skipToNext();
          break;
        case "previous":
          await this.spotify.skipToPrevious();
          break;
      }
      sendNoContent(response);
      return;
    }

    if (url.pathname === "/api/player/volume") {
      requireApiMethod(request, response, ["PUT"]);
      assertAuthorized(this.spotify);
      assertSameOrigin(request);
      const body = await readJsonObject(request);
      assertExactKeys(body, ["volumePercent"]);
      const volumePercent = body.volumePercent;
      if (
        typeof volumePercent !== "number" ||
        !Number.isInteger(volumePercent) ||
        volumePercent < 0 ||
        volumePercent > 100
      ) {
        throw new HttpError(400, "音量必须是 0 到 100 之间的整数。", "INVALID_VOLUME");
      }
      await this.spotify.setVolume(volumePercent);
      sendNoContent(response);
      return;
    }

    if (url.pathname === "/api/player/seek") {
      requireApiMethod(request, response, ["PUT"]);
      assertAuthorized(this.spotify);
      assertSameOrigin(request);
      const body = await readJsonObject(request);
      assertExactKeys(body, ["positionMs"]);
      const positionMs = body.positionMs;
      if (
        typeof positionMs !== "number"
        || !Number.isFinite(positionMs)
        || positionMs < 0
        || positionMs > 86_400_000
      ) {
        throw new HttpError(400, "播放进度必须是非负毫秒数。", "INVALID_SEEK_POSITION");
      }
      if (!this.spotify.seekToPosition) {
        throw new HttpError(501, "当前播放器客户端暂不支持调整播放进度。", "SEEK_UNSUPPORTED");
      }
      await this.spotify.seekToPosition(Math.round(positionMs));
      sendNoContent(response);
      return;
    }

    if (url.pathname === "/api/player/device") {
      requireApiMethod(request, response, ["PUT"]);
      assertAuthorized(this.spotify);
      assertSameOrigin(request);
      const body = await readJsonObject(request);
      assertExactKeys(body, ["deviceId", "play"]);
      const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : "";
      if (!deviceId || deviceId.length > 256) {
        throw new HttpError(400, "请选择有效的播放设备。", "INVALID_DEVICE");
      }
      const play = body.play;
      if (typeof play !== "boolean") {
        throw new HttpError(400, "设备切换参数无效。", "INVALID_DEVICE_PLAY_STATE");
      }
      await this.spotify.selectDevice(deviceId, play);
      sendNoContent(response);
      return;
    }

    sendJson(response, 404, { error: "NOT_FOUND", message: "没有找到这个播放器接口。" });
  }

  private async serveWebAsset(
    request: IncomingMessage,
    response: ServerResponse,
    pathname: string,
  ): Promise<void> {
    const relativePath = (
      pathname === "/"
      || pathname === "/settings"
      || pathname.startsWith("/settings/")
    )
      ? "index.html"
      : safeRelativePath(pathname);
    const noBody = request.method === "HEAD";
    let filePath: string | undefined;
    let body: Buffer | undefined;
    try {
      filePath = await resolveWebFile(this.webRoot, relativePath);
      if (filePath) body = await readFile(filePath);
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }

    if (!filePath || !body) {
      if (relativePath === "index.html") {
        this.renderFallbackStatus(response, noBody);
      } else {
        sendHtml(response, 404, page("资源不存在", "没有找到这个页面资源。"), undefined, noBody);
      }
      return;
    }

    response.statusCode = 200;
    response.setHeader("Content-Type", contentTypeFor(filePath));
    response.setHeader("Content-Length", body.byteLength);
    response.setHeader("Cache-Control", cacheControlFor(relativePath));
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' https: data:; connect-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; script-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (noBody) response.end();
    else response.end(body);
  }

  private renderFallbackStatus(response: ServerResponse, noBody = false): void {
    const authorized = this.spotify.isAuthorized();
    const statusText = authorized ? "已连接 Spotify" : "尚未连接 Spotify";
    const explanation = authorized
      ? "播放账号已经授权。Web 控制台尚未构建，请先运行 npm run build:web。"
      : "请先使用负责播放音乐的 Spotify Premium 账号完成授权。";
    const action = authorized ? "重新连接 Spotify" : "连接 Spotify";

    sendHtml(
      response,
      200,
      page(
        "办公唱机",
        `<p class="status ${authorized ? "connected" : "disconnected"}">${escapeHtml(statusText)}</p>
         <p>${escapeHtml(explanation)}</p>
         <p><a class="button" href="/auth/spotify">${escapeHtml(action)}</a></p>`,
        "",
        true,
      ),
      undefined,
      noBody,
    );
  }

  private beginSpotifyAuthorization(response: ServerResponse): void {
    const now = Date.now();
    this.pruneExpiredStates(now);
    while (this.oauthStates.size >= MAX_OAUTH_STATES) {
      const oldestState = this.oauthStates.keys().next().value as string | undefined;
      if (!oldestState) break;
      this.oauthStates.delete(oldestState);
    }

    const state = randomBytes(32).toString("base64url");
    this.oauthStates.set(state, now);

    response.writeHead(302, {
      "Cache-Control": "no-store",
      Location: this.spotify.createAuthorizationUrl(state),
      "Set-Cookie": this.stateCookie(state, STATE_TTL_MS / 1_000),
    });
    response.end();
  }

  private async finishSpotifyAuthorization(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> {
    const now = Date.now();
    this.pruneExpiredStates(now);

    const state = url.searchParams.get("state");
    const cookieState = readCookie(request.headers.cookie, STATE_COOKIE);
    const createdAt = state ? this.oauthStates.get(state) : undefined;
    const stateIsValid =
      state !== null &&
      cookieState !== undefined &&
      safeEqual(state, cookieState) &&
      createdAt !== undefined &&
      now - createdAt >= 0 &&
      now - createdAt <= STATE_TTL_MS;

    if (!stateIsValid || state === null) {
      sendHtml(
        response,
        400,
        page("授权校验失败", "授权请求已过期或来源不匹配，请返回首页重新连接 Spotify。", homeLink()),
        this.clearStateCookie(),
      );
      return;
    }

    this.oauthStates.delete(state);

    const spotifyError = url.searchParams.get("error");
    if (spotifyError) {
      const description = url.searchParams.get("error_description");
      const detail = description ? `Spotify 返回：${description}` : `Spotify 返回错误：${spotifyError}`;
      sendHtml(response, 400, page("未完成授权", detail, homeLink()), this.clearStateCookie());
      return;
    }

    const code = url.searchParams.get("code");
    if (!code) {
      sendHtml(
        response,
        400,
        page("授权响应无效", "Spotify 没有返回授权码，请返回首页重试。", homeLink()),
        this.clearStateCookie(),
      );
      return;
    }

    try {
      await this.spotify.exchangeAuthorizationCode(code);
    } catch (error) {
      console.error("Spotify 授权码交换失败", safeServerErrorCode(error));
      sendHtml(
        response,
        502,
        page("连接 Spotify 失败", "无法完成 Spotify 授权，请检查服务日志后重新尝试。", homeLink()),
        this.clearStateCookie(),
      );
      return;
    }

    response.writeHead(303, {
      "Cache-Control": "no-store",
      Location: "/?spotify=connected",
      "Referrer-Policy": "no-referrer",
      "Set-Cookie": this.clearStateCookie(),
      "X-Content-Type-Options": "nosniff",
    });
    response.end();
  }

  private pruneExpiredStates(now: number): void {
    for (const [state, createdAt] of this.oauthStates) {
      if (now - createdAt > STATE_TTL_MS || createdAt > now) this.oauthStates.delete(state);
    }
  }

  private stateCookie(value: string, maxAgeSeconds: number): string {
    const secure = this.secureCookie ? "; Secure" : "";
    return `${STATE_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
  }

  private clearStateCookie(): string {
    return this.stateCookie("", 0);
  }
}

export function createAuthServer(
  config: AppConfig,
  spotify: ControlSpotifyClient,
  options?: AuthServerOptions,
): AuthServer {
  return new AuthServer(config, spotify, options);
}

async function readJsonObject(request: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new HttpError(415, "播放器接口只接受 JSON 请求。", "JSON_REQUIRED");
  }

  const contentEncoding = request.headers["content-encoding"]?.trim().toLowerCase();
  if (contentEncoding && contentEncoding !== "identity") {
    throw new HttpError(415, "播放器接口不接受压缩请求内容。", "UNSUPPORTED_CONTENT_ENCODING");
  }

  const contentLengthHeader = request.headers["content-length"];
  if (contentLengthHeader && !/^\d+$/.test(contentLengthHeader)) {
    throw new HttpError(400, "请求长度无效。", "INVALID_CONTENT_LENGTH");
  }
  if (contentLengthHeader && Number(contentLengthHeader) > MAX_JSON_BODY_BYTES) {
    request.resume();
    throw new HttpError(413, "请求内容过大。", "BODY_TOO_LARGE");
  }

  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_JSON_BODY_BYTES) {
        request.resume();
        throw new HttpError(413, "请求内容过大。", "BODY_TOO_LARGE");
      }
      chunks.push(buffer);
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "请求内容未完整传输。", "INCOMPLETE_REQUEST_BODY");
  }

  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "请求 JSON 无法识别。", "INVALID_JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "请求内容必须是 JSON 对象。", "INVALID_JSON_OBJECT");
  }
  return value as Record<string, unknown>;
}

function assertAuthorized(spotify: ControlSpotifyClient): void {
  if (!spotify.isAuthorized()) {
    throw new HttpError(401, "Spotify 尚未连接，请先完成授权。", "SPOTIFY_NOT_AUTHORIZED");
  }
}

function assertExactKeys(value: Record<string, unknown>, expected: readonly string[]): void {
  const keys = Object.keys(value);
  if (keys.length !== expected.length || keys.some((key) => !expected.includes(key))) {
    throw new HttpError(400, "请求字段不完整或包含未知字段。", "INVALID_REQUEST_FIELDS");
  }
}

function isPlayerAction(value: unknown): value is PlayerAction {
  return value === "play" || value === "pause" || value === "next" || value === "previous";
}

function assertTrustedHost(
  request: IncomingMessage,
  trustedHostnames: ReadonlySet<string>,
): void {
  const host = request.headers.host?.trim();
  if (!host) {
    throw new HttpError(400, "请求缺少主机信息。", "HOST_REQUIRED");
  }

  let hostname: string;
  try {
    hostname = normalizeListenHost(new URL(`http://${host}`).hostname);
  } catch {
    throw new HttpError(400, "请求主机无法识别。", "INVALID_HOST");
  }
  if (!trustedHostnames.has(hostname)) {
    throw new HttpError(403, "不允许通过这个主机名访问播放器。", "UNTRUSTED_HOST");
  }
}

function assertSameOrigin(request: IncomingMessage): void {
  const fetchSite = request.headers["sec-fetch-site"]?.trim().toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new HttpError(403, "不允许从其他网站控制播放器。", "CROSS_ORIGIN_BLOCKED");
  }

  const origin = request.headers.origin;
  if (!origin) {
    throw new HttpError(403, "播放器控制请求缺少来源信息。", "ORIGIN_REQUIRED");
  }

  let originUrl: URL;
  let requestOrigin: URL;
  try {
    originUrl = new URL(origin);
    requestOrigin = new URL(`http://${request.headers.host ?? ""}`);
  } catch {
    throw new HttpError(403, "请求来源无效。", "INVALID_ORIGIN");
  }
  if (originUrl.protocol !== "http:" || originUrl.origin !== requestOrigin.origin) {
    throw new HttpError(403, "不允许从其他网站控制播放器。", "CROSS_ORIGIN_BLOCKED");
  }
}

function normalizeListenHost(host: string): string {
  const normalized = host.trim().toLowerCase();
  if (normalized.startsWith("[") && normalized.endsWith("]")) return normalized.slice(1, -1);
  return normalized;
}

function runtimeMetricsFor(spotify: ControlSpotifyClient): SpotifyRuntimeMetricsView {
  try {
    const metrics = spotify.getRuntimeMetrics?.();
    if (metrics) return metrics;
  } catch {
    // Health must remain a liveness response even if metrics collection fails.
  }
  return {
    apiAttempts: 0,
    cacheHits: 0,
    coalescedReads: 0,
    staleResponses: 0,
    circuitRejections: 0,
    connectivityChecks: 0,
    recoveryProbes: 0,
  };
}

function syncIsDependencyDegraded(sync: SyncState): boolean {
  if (sync.status === "offline" || sync.status === "rate_limited") return true;
  if (sync.status === "fresh") return false;
  return sync.staleResources.some(
    (resource) => sync.resourceLastSuccessfulAt[resource] === null,
  );
}

function storageHealthFor(
  ledger: AuthServerOptions["requestLedger"],
): StorageHealthView {
  if (!ledger?.getStorageHealth) {
    return {
      status: "ok",
      lastSuccessfulAt: null,
      lastFailureAt: null,
      consecutiveFailures: 0,
    };
  }
  try {
    return ledger.getStorageHealth();
  } catch {
    return {
      status: "degraded",
      lastSuccessfulAt: null,
      lastFailureAt: null,
      consecutiveFailures: 1,
    };
  }
}

function assertLoopbackHost(host: string): void {
  const isIpv4Loopback = /^127(?:\.\d{1,3}){3}$/.test(host)
    && host.split(".").every((part) => Number(part) <= 255);
  const isIpv6Loopback = host === "::1" || host === "0:0:0:0:0:0:0:1";
  const isMappedLoopback = /^::ffff:127(?:\.\d{1,3}){3}$/.test(host)
    && host.slice("::ffff:".length).split(".").every((part) => Number(part) <= 255);
  if (host !== "localhost" && !isIpv4Loopback && !isIpv6Loopback && !isMappedLoopback) {
    throw new Error(
      `控制台只能监听本机回环地址；当前 SERVER_HOST 为 ${host || "(空)"}。`,
    );
  }
}

function requireMethod(
  request: IncomingMessage,
  response: ServerResponse,
  allowed: readonly string[],
): void {
  if (request.method && allowed.includes(request.method)) return;
  response.setHeader("Allow", allowed.join(", "));
  throw new HttpError(405, "不支持这种请求方式。", "METHOD_NOT_ALLOWED");
}

function requireApiMethod(
  request: IncomingMessage,
  response: ServerResponse,
  allowed: readonly string[],
): void {
  requireMethod(request, response, allowed);
}

function safeRelativePath(pathname: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, "请求地址无法识别。", "INVALID_URL");
  }
  if (decoded.includes("\0")) {
    throw new HttpError(400, "请求地址无法识别。", "INVALID_URL");
  }

  const segments = decoded.replace(/\\/g, "/").split("/").filter(Boolean);
  if (segments.some((segment) => segment === "." || segment === ".." || segment.startsWith("."))) {
    throw new HttpError(400, "请求地址无法识别。", "INVALID_URL");
  }
  return segments.join(path.sep);
}

async function resolveWebFile(webRoot: string, relativePath: string): Promise<string | undefined> {
  const candidate = path.resolve(webRoot, relativePath);
  if (!isWithinDirectory(webRoot, candidate)) return undefined;

  const [realRoot, realFile] = await Promise.all([realpath(webRoot), realpath(candidate)]);
  if (!isWithinDirectory(realRoot, realFile)) return undefined;
  const fileStat = await stat(realFile);
  return fileStat.isFile() ? realFile : undefined;
}

function isWithinDirectory(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function isMissingFile(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    ((error as { code?: unknown }).code === "ENOENT" ||
      (error as { code?: unknown }).code === "ENOTDIR"),
  );
}

function cacheControlFor(relativePath: string): string {
  if (relativePath === "index.html") return "no-store";
  const filename = path.basename(relativePath);
  return /-[A-Za-z0-9_-]{8,}\./.test(filename)
    ? "public, max-age=31536000, immutable"
    : "public, max-age=3600";
}

function contentTypeFor(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
    case ".map":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".avif":
      return "image/avif";
    case ".gif":
      return "image/gif";
    case ".ico":
      return "image/x-icon";
    case ".txt":
      return "text/plain; charset=utf-8";
    case ".webmanifest":
      return "application/manifest+json; charset=utf-8";
    case ".woff":
      return "font/woff";
    case ".woff2":
      return "font/woff2";
    default:
      return "application/octet-stream";
  }
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const rawValue = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });
}

function homeLink(): string {
  return '<p><a href="/">返回播放器</a></p>';
}

function page(title: string, message: string, additionalMarkup = "", messageContainsMarkup = false): string {
  const body = messageContainsMarkup ? message : `<p>${escapeHtml(message)}</p>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #090b0a; color: #f1f4f0; }
    body { max-width: 42rem; margin: 10vh auto; padding: 0 1.25rem; line-height: 1.6; }
    main { border: 1px solid #252a26; border-radius: .5rem; padding: 1.5rem; background: #111411; }
    a { color: #7be6a0; }
    .status { font-weight: 700; }
    .connected { color: #63db8d; }
    .disconnected { color: #f0b35a; }
    .button { display: inline-block; padding: .65rem 1rem; border-radius: .25rem; background: #63db8d; color: #07150c; font-weight: 700; text-decoration: none; }
  </style>
</head>
<body><main><h1>${escapeHtml(title)}</h1>${body}${additionalMarkup}</main></body>
</html>`;
}

function sendHtml(
  response: ServerResponse,
  status: number,
  body: string,
  cookie?: string,
  noBody = false,
): void {
  response.statusCode = status;
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader("Content-Length", Buffer.byteLength(body));
  response.setHeader("Cache-Control", "no-store");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  );
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (cookie) response.setHeader("Set-Cookie", cookie);
  response.end(noBody ? undefined : body);
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Content-Length", Buffer.byteLength(body));
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end(body);
}

function sendNoContent(response: ServerResponse): void {
  response.statusCode = 204;
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.end();
}

function sendApiError(response: ServerResponse, error: unknown): void {
  if (error instanceof HttpError) {
    sendJson(response, error.status, { error: error.code, message: error.message });
    return;
  }

  if (error instanceof UserVisibleError) {
    sendJson(response, spotifyErrorStatus(error.code), {
      error: error.code,
      message: error.message,
    });
    return;
  }

  if (error instanceof AdminSettingsRequestError) {
    sendJson(response, error.status, { error: error.code, message: error.message });
    return;
  }

  if (error instanceof SettingsRevisionConflictError) {
    sendJson(response, 409, {
      error: error.code,
      message: "设置已被其他页面更新，请刷新后重新提交。",
    });
    return;
  }

  if (error instanceof RuntimeSettingsValidationError) {
    sendJson(response, 400, {
      error: error.code,
      message: error.message,
    });
    return;
  }

  if (
    error instanceof SettingsStoreError
    || error instanceof SecretStoreError
    || error instanceof SecretProtectionError
  ) {
    console.error("管理设置存储操作失败", safeServerErrorCode(error));
    sendJson(response, 500, {
      error: error.code,
      message: error.message,
    });
    return;
  }

  console.error("播放器 API 请求失败", safeServerErrorCode(error));
  sendJson(response, 500, {
    error: "INTERNAL_ERROR",
    message: "播放器服务暂时出错，请稍后重试。",
  });
}

function spotifyErrorStatus(code: string): number {
  if (
    code === "SPOTIFY_NOT_AUTHORIZED" ||
    code === "SPOTIFY_UNAUTHORIZED" ||
    code === "SPOTIFY_AUTH_FAILED"
  ) {
    return 401;
  }
  if (code === "SPOTIFY_FORBIDDEN") return 403;
  if (code === "SPOTIFY_RATE_LIMITED") return 429;
  if (
    code === "NO_DEVICE" ||
    code === "NO_ACTIVE_DEVICE" ||
    code === "DEVICE_NOT_FOUND" ||
    code === "DEVICE_RESTRICTED" ||
    code === "SPOTIFY_PLAYER_NOT_FOUND" ||
    code === "DUPLICATE_TRACK" ||
    code === "RANDOM_POOL_EMPTY" ||
    code === "RANDOM_POOL_EXHAUSTED" ||
    code === "PLAYLIST_ALL_DUPLICATE"
  ) {
    return 409;
  }
  if (
    code === "SPOTIFY_NETWORK" ||
    code === "SPOTIFY_AUTH_NETWORK" ||
    code === "SPOTIFY_API_ERROR" ||
    code === "SPOTIFY_UPSTREAM_UNAVAILABLE" ||
    code === "SPOTIFY_BAD_TOKEN_RESPONSE" ||
    code === "SPOTIFY_NO_REFRESH_TOKEN"
  ) {
    return 502;
  }
  return 400;
}

function parseOptionalRequesterName(rawValue: unknown): string | undefined {
  if (rawValue === undefined) return undefined;
  if (typeof rawValue !== "string") {
    throw new HttpError(400, "点歌人名称格式无效。", "INVALID_REQUESTER_NAME");
  }
  const trimmed = rawValue.trim();
  if (trimmed.length > 40) {
    throw new HttpError(400, "点歌人名称不能超过 40 个字符。", "INVALID_REQUESTER_NAME");
  }
  return trimmed || undefined;
}

function safeServerErrorCode(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return error instanceof Error && error.name ? error.name : "UNKNOWN";
}
