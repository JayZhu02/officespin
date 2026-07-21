import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { AppConfig } from "./config.js";
import type {
  BotConnectionView,
  DevicesResponse,
  JukeboxSnapshot,
  PlayerAction,
  PlayerResponse,
  QueueView,
  RuntimeInfoView,
  SpotifyRuntimeMetricsView,
  StaleResource,
  StorageHealthView,
  SyncState,
} from "./control-api.js";
import type { DingTalkConnectionState } from "./dingtalk-bot.js";
import { UserVisibleError } from "./errors.js";
import { toDeviceViews, toPlaybackView, toQueueView } from "./player-view.js";
import type { RequestLedger } from "./request-ledger.js";
import type { SpotifyClient } from "./spotify-client.js";
import type { SpotifyDevice, SpotifyPlaybackState, SpotifyQueue } from "./spotify-types.js";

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
> & Partial<Pick<SpotifyClient, "getRuntimeMetrics" | "getSyncState">>;

export interface AuthServerOptions {
  /** Override the build output directory, primarily for integration tests. */
  webRoot?: string;
  /** Port 0 is supported so integration tests can request an ephemeral port. */
  port?: number;
  host?: string;
  /** Optional local request history used for conservative queue attribution. */
  requestLedger?: Pick<RequestLedger, "matchQueueRequests">
    & Partial<Pick<RequestLedger, "getStorageHealth">>;
  /** Read lazily so health reflects the live SDK-owned reconnect state. */
  getDingTalkState?: () => DingTalkConnectionState;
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
  private readonly getDingTalkState?: () => DingTalkConnectionState;
  private readonly runtime: Pick<RuntimeInfoView, "releaseId" | "startedAt" | "pid">;
  private readonly now: () => number;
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
    this.getDingTalkState = options.getDingTalkState;
    this.now = options.now ?? Date.now;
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

        console.error("本地 HTTP 服务处理请求失败", error);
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
      const spotifySync = syncStateFor(this.spotify);
      const dingtalk = dingTalkStateFor(this.getDingTalkState);
      const storage = storageHealthFor(this.requestLedger);
      const degraded = !spotifyAuthorized
        || syncIsDependencyDegraded(spotifySync)
        || Boolean(dingtalk && !dingtalk.connected)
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
    if (url.pathname === "/api/snapshot") {
      requireApiMethod(request, response, ["GET"]);
      if (!this.spotify.isAuthorized()) {
        const generatedAt = new Date(this.now()).toISOString();
        const result: JukeboxSnapshot = {
          schemaVersion: 1,
          generatedAt,
          authorized: false,
          playback: null,
          queue: toQueueView(),
          devices: [],
          selectedDeviceId: null,
          sync: syncStateFor(this.spotify),
          bot: dingTalkStateFor(this.getDingTalkState),
        };
        sendJson(response, 200, result);
        return;
      }

      const [playbackResult, queueResult, devicesResult] = await Promise.allSettled([
        this.spotify.getPlaybackState(),
        this.spotify.getQueue(),
        this.spotify.getDevices(),
      ]);
      const generatedAt = new Date(this.now()).toISOString();
      const playback = settledValue(playbackResult);
      const queue = settledValue(queueResult);
      const devices = settledValue(devicesResult) ?? [];
      const selectedDeviceId = effectiveDeviceId(
        devices,
        this.spotify.getSelectedDeviceId(),
        this.config.spotify.deviceName,
      );
      const failedResources: StaleResource[] = [];
      if (playbackResult.status === "rejected") failedResources.push("playback");
      if (queueResult.status === "rejected") failedResources.push("queue");
      if (devicesResult.status === "rejected") failedResources.push("devices");
      const result: JukeboxSnapshot = {
        schemaVersion: 1,
        generatedAt,
        authorized: true,
        playback: playbackResult.status === "fulfilled"
          ? toPlaybackView(playback, selectedDeviceId)
          : null,
        queue: queue ? this.toQueueView(queue, playback, generatedAt) : toQueueView(),
        devices: toDeviceViews(devices, selectedDeviceId),
        selectedDeviceId,
        sync: syncStateWithReadFailures(syncStateFor(this.spotify), failedResources),
        bot: dingTalkStateFor(this.getDingTalkState),
      };
      sendJson(response, 200, result);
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
      const result: PlayerResponse = {
        authorized: true,
        playback: toPlaybackView(playback, selectedDeviceId),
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
      const result: QueueView = this.toQueueView(queue);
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
      const selectedDeviceId = effectiveDeviceId(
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

  private toQueueView(
    queue: SpotifyQueue,
    playback?: SpotifyPlaybackState,
    estimatedAt?: string,
  ): QueueView {
    // Attribute against the complete upstream queue first. Slicing first can
    // incorrectly turn a duplicate URI after item 30 into a unique match.
    const attributions = this.requestLedger?.matchQueueRequests(queue.queue);
    return toQueueView(queue, {
      attributions,
      currentRemainingMs: playbackRemainingMs(playback),
      estimatedAt,
    });
  }

  private async serveWebAsset(
    request: IncomingMessage,
    response: ServerResponse,
    pathname: string,
  ): Promise<void> {
    const relativePath = pathname === "/" ? "index.html" : safeRelativePath(pathname);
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
        "办公室点歌台",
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
      console.error("Spotify 授权码交换失败", error);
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

function syncStateFor(spotify: ControlSpotifyClient): SyncState {
  if (spotify.getSyncState) {
    const raw = spotify.getSyncState() as ReturnType<NonNullable<ControlSpotifyClient["getSyncState"]>>
      & Partial<SyncState>;
    const lastSuccessfulAt = raw.lastSuccessfulAt ?? null;
    const resourceLastSuccessfulAt = raw.resourceLastSuccessfulAt ?? {
      playback: lastSuccessfulAt,
      queue: lastSuccessfulAt,
      devices: lastSuccessfulAt,
    };
    return {
      status: raw.status,
      lastSuccessfulAt,
      resourceLastSuccessfulAt,
      nextCheckAt: raw.nextCheckAt ?? null,
      nextRetryAt: raw.nextRetryAt,
      consecutiveFailures: raw.consecutiveFailures,
      staleResources: raw.staleResources,
    };
  }
  const authorized = spotify.isAuthorized();
  const lastSuccessfulAt = authorized ? new Date().toISOString() : null;
  return {
    status: authorized ? "fresh" : "stale",
    lastSuccessfulAt,
    resourceLastSuccessfulAt: {
      playback: lastSuccessfulAt,
      queue: lastSuccessfulAt,
      devices: lastSuccessfulAt,
    },
    nextCheckAt: null,
    nextRetryAt: null,
    consecutiveFailures: 0,
    staleResources: authorized ? [] : ["playback", "queue", "devices"],
  };
}

function dingTalkStateFor(
  provider: (() => DingTalkConnectionState) | undefined,
): BotConnectionView | null {
  if (!provider) return null;
  try {
    const state = provider();
    const droppedMessages = "droppedMessages" in state
      && typeof state.droppedMessages === "number"
      && Number.isFinite(state.droppedMessages)
      ? Math.max(0, Math.trunc(state.droppedMessages))
      : 0;
    return { ...state, droppedMessages };
  } catch {
    return {
      connected: false,
      reconnecting: false,
      queuedMessages: 0,
      droppedMessages: 0,
      status: "disconnected",
    };
  }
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

function syncStateWithReadFailures(
  sync: SyncState,
  failedResources: readonly StaleResource[],
): SyncState {
  if (failedResources.length === 0) return sync;
  const staleResources = [...new Set([...sync.staleResources, ...failedResources])];
  return {
    ...sync,
    status: sync.status === "fresh" ? "stale" : sync.status,
    staleResources,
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

function settledValue<T>(result: PromiseSettledResult<T>): T | undefined {
  return result.status === "fulfilled" ? result.value : undefined;
}

function playbackRemainingMs(playback?: SpotifyPlaybackState): number | null {
  if (!playback?.item) return null;
  const durationMs = Number.isFinite(playback.item.duration_ms)
    ? Math.max(0, Math.trunc(playback.item.duration_ms))
    : 0;
  const progressMs = Number.isFinite(playback.progress_ms)
    ? Math.max(0, Math.trunc(playback.progress_ms ?? 0))
    : 0;
  return Math.max(0, durationMs - progressMs);
}

function effectiveDeviceId(
  devices: readonly SpotifyDevice[],
  explicitlySelectedId: string | undefined,
  configuredName: string | undefined,
): string | null {
  const usableDevices = devices.filter((device) => device.id && !device.is_restricted);
  if (explicitlySelectedId) return explicitlySelectedId;

  if (configuredName) {
    return usableDevices.find(
      (device) => device.name.localeCompare(configuredName, undefined, { sensitivity: "accent" }) === 0,
    )?.id ?? null;
  }

  return usableDevices.find((device) => device.is_active)?.id
    ?? (usableDevices.length === 1 ? usableDevices[0]?.id ?? null : null);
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

  console.error("播放器 API 请求失败", error);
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
    code === "SPOTIFY_PLAYER_NOT_FOUND"
  ) {
    return 409;
  }
  if (
    code === "SPOTIFY_NETWORK" ||
    code === "SPOTIFY_AUTH_NETWORK" ||
    code === "SPOTIFY_API_ERROR" ||
    code === "SPOTIFY_BAD_TOKEN_RESPONSE" ||
    code === "SPOTIFY_NO_REFRESH_TOKEN"
  ) {
    return 502;
  }
  return 400;
}
