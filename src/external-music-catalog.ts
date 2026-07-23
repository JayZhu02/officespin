import axios from "axios";

import { UserVisibleError } from "./errors.js";
import type { ExternalMusicProvider } from "./spotify-types.js";

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const USER_AGENT = "DingBeat/0.1 music-metadata-resolver";

export interface ExternalCatalogTrack {
  provider: ExternalMusicProvider;
  id: string;
  name: string;
  durationMs: number;
  artists: string[];
  album?: string;
  externalUrl: string;
}

export interface ExternalMusicCatalog {
  readonly provider: ExternalMusicProvider;
  searchTracks(query: string, limit: number): Promise<ExternalCatalogTrack[]>;
  getTrack(id: string): Promise<ExternalCatalogTrack | undefined>;
}

export interface CatalogHttpRequest {
  url: string;
  headers: Readonly<Record<string, string>>;
  timeoutMs: number;
}

export interface CatalogHttpResponse {
  status: number;
  data: unknown;
}

export type CatalogHttpClient = (request: CatalogHttpRequest) => Promise<CatalogHttpResponse>;

export interface ExternalCatalogOptions {
  httpClient?: CatalogHttpClient;
  timeoutMs?: number;
}

export class NeteaseMusicCatalog implements ExternalMusicCatalog {
  readonly provider = "netease" as const;
  private readonly httpClient: CatalogHttpClient;
  private readonly timeoutMs: number;

  constructor(options: ExternalCatalogOptions = {}) {
    this.httpClient = options.httpClient ?? defaultHttpClient;
    this.timeoutMs = positiveTimeout(options.timeoutMs);
  }

  async searchTracks(query: string, limit: number): Promise<ExternalCatalogTrack[]> {
    const normalized = query.trim();
    if (!normalized) return [];
    const url = new URL("/api/search/get/web", "https://music.163.com");
    url.search = new URLSearchParams({
      s: normalized,
      type: "1",
      limit: String(safeLimit(limit)),
      offset: "0",
    }).toString();
    const data = await this.request(url);
    const songs = arrayAt(recordAt(asRecord(data), "result"), "songs");
    return songs.map(toNeteaseTrack).filter(isTrack);
  }

  async getTrack(id: string): Promise<ExternalCatalogTrack | undefined> {
    if (!/^\d{1,20}$/.test(id)) return undefined;
    const url = new URL("/api/song/detail/", "https://music.163.com");
    url.search = new URLSearchParams({ id, ids: `[${id}]` }).toString();
    const data = await this.request(url);
    return arrayAt(asRecord(data), "songs").map(toNeteaseTrack).find(isTrack);
  }

  private request(url: URL): Promise<unknown> {
    return requestCatalogJson(
      this.provider,
      "网易云音乐",
      this.httpClient,
      {
        url: url.toString(),
        headers: {
          Accept: "application/json",
          Referer: "https://music.163.com/",
          "User-Agent": USER_AGENT,
        },
        timeoutMs: this.timeoutMs,
      },
    );
  }
}

export class QqMusicCatalog implements ExternalMusicCatalog {
  readonly provider = "qq" as const;
  private readonly httpClient: CatalogHttpClient;
  private readonly timeoutMs: number;

  constructor(options: ExternalCatalogOptions = {}) {
    this.httpClient = options.httpClient ?? defaultHttpClient;
    this.timeoutMs = positiveTimeout(options.timeoutMs);
  }

  async searchTracks(query: string, limit: number): Promise<ExternalCatalogTrack[]> {
    const normalized = query.trim();
    if (!normalized) return [];
    const url = new URL("/soso/fcgi-bin/client_search_cp", "https://c.y.qq.com");
    url.search = new URLSearchParams({
      p: "1",
      n: String(safeLimit(limit)),
      w: normalized,
      format: "json",
    }).toString();
    const data = await this.request(url);
    const song = recordAt(recordAt(asRecord(data), "data"), "song");
    return arrayAt(song, "list").map(toQqTrack).filter(isTrack);
  }

  async getTrack(id: string): Promise<ExternalCatalogTrack | undefined> {
    if (!/^[A-Za-z0-9]{10,32}$/.test(id)) return undefined;
    const url = new URL("/v8/fcg-bin/fcg_play_single_song.fcg", "https://c.y.qq.com");
    url.search = new URLSearchParams({ songmid: id, format: "json" }).toString();
    const data = await this.request(url);
    return arrayAt(asRecord(data), "data").map(toQqTrack).find(isTrack);
  }

  private request(url: URL): Promise<unknown> {
    return requestCatalogJson(
      this.provider,
      "QQ 音乐",
      this.httpClient,
      {
        url: url.toString(),
        headers: {
          Accept: "application/json",
          Referer: "https://y.qq.com/",
          "User-Agent": USER_AGENT,
        },
        timeoutMs: this.timeoutMs,
      },
    );
  }
}

async function defaultHttpClient(request: CatalogHttpRequest): Promise<CatalogHttpResponse> {
  const response = await axios.request<unknown>({
    url: request.url,
    method: "GET",
    headers: request.headers,
    timeout: request.timeoutMs,
    maxContentLength: MAX_RESPONSE_BYTES,
    maxBodyLength: MAX_RESPONSE_BYTES,
    validateStatus: () => true,
  });
  return { status: response.status, data: response.data };
}

async function requestCatalogJson(
  provider: ExternalMusicProvider,
  label: string,
  httpClient: CatalogHttpClient,
  request: CatalogHttpRequest,
): Promise<unknown> {
  let response: CatalogHttpResponse;
  try {
    response = await httpClient(request);
  } catch (error) {
    throw new UserVisibleError(
      `暂时无法连接${label}，请稍后再试。`,
      provider === "netease" ? "NETEASE_MUSIC_NETWORK" : "QQ_MUSIC_NETWORK",
      { cause: error },
    );
  }
  if (!Number.isInteger(response.status) || response.status < 200 || response.status >= 300) {
    throw new UserVisibleError(
      `${label}查询暂时失败（HTTP ${safeStatus(response.status)}），请稍后再试。`,
      provider === "netease" ? "NETEASE_MUSIC_UPSTREAM" : "QQ_MUSIC_UPSTREAM",
    );
  }
  return response.data;
}

function toNeteaseTrack(value: unknown): ExternalCatalogTrack | null {
  const track = asRecord(value);
  const id = identifier(track?.id);
  const name = text(track?.name);
  const artistValues = Array.isArray(track?.artists)
    ? track.artists
    : Array.isArray(track?.ar) ? track.ar : [];
  const artists = artistValues
    .map((artist) => text(asRecord(artist)?.name))
    .filter((artist): artist is string => Boolean(artist));
  if (!id || !name || artists.length === 0) return null;
  const albumRecord = asRecord(track?.album) ?? asRecord(track?.al);
  const durationMs = nonNegativeNumber(track?.duration ?? track?.dt);
  return {
    provider: "netease",
    id,
    name,
    durationMs,
    artists,
    album: text(albumRecord?.name),
    externalUrl: `https://music.163.com/song?id=${encodeURIComponent(id)}`,
  };
}

function toQqTrack(value: unknown): ExternalCatalogTrack | null {
  const track = asRecord(value);
  const id = text(track?.songmid ?? track?.mid);
  const name = text(track?.songname ?? track?.name ?? track?.title);
  const singers = Array.isArray(track?.singer) ? track.singer : [];
  const artists = singers
    .map((singer) => text(asRecord(singer)?.name ?? asRecord(singer)?.title))
    .filter((artist): artist is string => Boolean(artist));
  if (!id || !/^[A-Za-z0-9]{10,32}$/.test(id) || !name || artists.length === 0) return null;
  const albumRecord = asRecord(track?.album);
  const album = text(track?.albumname ?? albumRecord?.name ?? albumRecord?.title);
  return {
    provider: "qq",
    id,
    name,
    durationMs: nonNegativeNumber(track?.interval) * 1_000,
    artists,
    album,
    externalUrl: `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(id)}`,
  };
}

function safeLimit(value: number): number {
  return Math.max(1, Math.min(10, Math.trunc(Number.isFinite(value) ? value : 5)));
}

function positiveTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(value) || value <= 0) throw new RangeError("timeoutMs must be positive");
  return Math.trunc(value);
}

function safeStatus(value: number): string {
  return Number.isInteger(value) && value >= 100 && value <= 599 ? String(value) : "未知";
}

function isTrack(value: ExternalCatalogTrack | null): value is ExternalCatalogTrack {
  return value !== null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function recordAt(
  value: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown> | undefined {
  return asRecord(value?.[key]);
}

function arrayAt(value: Record<string, unknown> | undefined, key: string): unknown[] {
  const result = value?.[key];
  return Array.isArray(result) ? result : [];
}

function identifier(value: unknown): string | undefined {
  if (typeof value === "string" && /^\d{1,20}$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return undefined;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = decodeHtml(value).replace(/<[^>]*>/g, "").trim();
  return normalized || undefined;
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d{1,7});/g, (match, digits: string) => {
      const point = Number(digits);
      return Number.isInteger(point) && point >= 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : match;
    });
}
