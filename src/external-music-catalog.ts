import axios, { type AxiosProxyConfig } from "axios";

import { UserVisibleError } from "./errors.js";
import { toAxiosProxyConfig } from "./music-share-resolver.js";
import type { ExternalMusicProvider } from "./spotify-types.js";

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const USER_AGENT = "OfficeSpin/0.1 music-metadata-resolver";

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
  proxy?: AxiosProxyConfig;
}

export interface CatalogHttpResponse {
  status: number;
  data: unknown;
}

export type CatalogHttpClient = (request: CatalogHttpRequest) => Promise<CatalogHttpResponse>;

export interface ExternalCatalogOptions {
  httpClient?: CatalogHttpClient;
  timeoutMs?: number;
  /** Optional proxy URL (or getter) for overseas metadata endpoints (e.g. YouTube/Apple Music). */
  proxyUrl?: string | (() => string | undefined);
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

export class AppleMusicCatalog implements ExternalMusicCatalog {
  readonly provider = "apple" as const;
  private readonly httpClient: CatalogHttpClient;
  private readonly timeoutMs: number;
  private readonly proxyUrl?: string | (() => string | undefined);

  constructor(options: ExternalCatalogOptions = {}) {
    this.httpClient = options.httpClient ?? defaultHttpClient;
    this.timeoutMs = positiveTimeout(options.timeoutMs);
    this.proxyUrl = options.proxyUrl;
  }

  async searchTracks(query: string, limit: number): Promise<ExternalCatalogTrack[]> {
    const normalized = query.trim();
    if (!normalized) return [];
    const url = new URL("/search", "https://itunes.apple.com");
    url.search = new URLSearchParams({
      term: normalized,
      media: "music",
      entity: "song",
      limit: String(safeLimit(limit)),
    }).toString();
    const data = await this.request(url);
    return arrayAt(asRecord(data), "results").map(toAppleTrack).filter(isTrack);
  }

  async getTrack(id: string): Promise<ExternalCatalogTrack | undefined> {
    if (!/^\d{5,20}$/.test(id)) return undefined;
    const url = new URL("/lookup", "https://itunes.apple.com");
    url.search = new URLSearchParams({ id, entity: "song" }).toString();
    const data = await this.request(url);
    return arrayAt(asRecord(data), "results").map(toAppleTrack).find(isTrack);
  }

  private request(url: URL): Promise<unknown> {
    const rawProxy = typeof this.proxyUrl === "function" ? this.proxyUrl() : this.proxyUrl;
    return requestCatalogJson(
      this.provider,
      "Apple Music",
      this.httpClient,
      {
        url: url.toString(),
        headers: {
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        timeoutMs: this.timeoutMs,
        proxy: toAxiosProxyConfig(rawProxy),
      },
    );
  }
}

export class KugouMusicCatalog implements ExternalMusicCatalog {
  readonly provider = "kugou" as const;
  private readonly httpClient: CatalogHttpClient;
  private readonly timeoutMs: number;

  constructor(options: ExternalCatalogOptions = {}) {
    this.httpClient = options.httpClient ?? defaultHttpClient;
    this.timeoutMs = positiveTimeout(options.timeoutMs);
  }

  async searchTracks(query: string, limit: number): Promise<ExternalCatalogTrack[]> {
    const normalized = query.trim();
    if (!normalized) return [];
    const url = new URL("/api/v3/search/song", "https://mobilecdn.kugou.com");
    url.search = new URLSearchParams({
      format: "json",
      keyword: normalized,
      page: "1",
      pagesize: String(safeLimit(limit)),
    }).toString();
    const data = await this.request(url);
    const list = arrayAt(recordAt(asRecord(data), "data"), "info");
    return list.map(toKugouSearchTrack).filter(isTrack);
  }

  async getTrack(id: string): Promise<ExternalCatalogTrack | undefined> {
    const hash = id.trim().toUpperCase();
    if (!/^[A-F0-9]{32}$/.test(hash)) return undefined;
    const url = new URL("/app/i/getSongInfo.php", "https://m.kugou.com");
    url.search = new URLSearchParams({ cmd: "playInfo", hash }).toString();
    const data = await this.request(url);
    return toKugouInfoTrack(data, hash) ?? undefined;
  }

  private request(url: URL): Promise<unknown> {
    return requestCatalogJson(
      this.provider,
      "酷狗音乐",
      this.httpClient,
      {
        url: url.toString(),
        headers: {
          Accept: "application/json",
          Referer: "https://www.kugou.com/",
          "User-Agent": USER_AGENT,
        },
        timeoutMs: this.timeoutMs,
      },
    );
  }
}

export class KuwoMusicCatalog implements ExternalMusicCatalog {
  readonly provider = "kuwo" as const;
  private readonly httpClient: CatalogHttpClient;
  private readonly timeoutMs: number;

  constructor(options: ExternalCatalogOptions = {}) {
    this.httpClient = options.httpClient ?? defaultHttpClient;
    this.timeoutMs = positiveTimeout(options.timeoutMs);
  }

  async searchTracks(query: string, limit: number): Promise<ExternalCatalogTrack[]> {
    const normalized = query.trim();
    if (!normalized) return [];
    const url = new URL("/r.s", "https://search.kuwo.cn");
    url.search = new URLSearchParams({
      all: normalized,
      ft: "music",
      rformat: "json",
      encoding: "utf8",
      rn: String(safeLimit(limit)),
      pn: "0",
      vipver: "1",
    }).toString();
    const raw = await this.request(url);
    const parsed = parseLooseJson(raw);
    return arrayAt(asRecord(parsed), "abslist").map(toKuwoSearchTrack).filter(isTrack);
  }

  async getTrack(id: string): Promise<ExternalCatalogTrack | undefined> {
    if (!/^\d{1,20}$/.test(id)) return undefined;
    const url = new URL("/newh5/singles/songinfoandlrc", "https://m.kuwo.cn");
    url.search = new URLSearchParams({ musicId: id }).toString();
    const data = await this.request(url);
    const songInfo = recordAt(recordAt(asRecord(data), "data"), "songinfo");
    return toKuwoDetailTrack(songInfo, id) ?? undefined;
  }

  private request(url: URL): Promise<unknown> {
    return requestCatalogJson(
      this.provider,
      "酷我音乐",
      this.httpClient,
      {
        url: url.toString(),
        headers: {
          Accept: "application/json",
          Referer: "https://www.kuwo.cn/",
          "User-Agent": USER_AGENT,
        },
        timeoutMs: this.timeoutMs,
      },
    );
  }
}

export class BilibiliMusicCatalog implements ExternalMusicCatalog {
  readonly provider = "bilibili" as const;
  private readonly httpClient: CatalogHttpClient;
  private readonly timeoutMs: number;

  constructor(options: ExternalCatalogOptions = {}) {
    this.httpClient = options.httpClient ?? defaultHttpClient;
    this.timeoutMs = positiveTimeout(options.timeoutMs);
  }

  async searchTracks(query: string, limit: number): Promise<ExternalCatalogTrack[]> {
    const normalized = query.trim();
    if (!normalized) return [];
    const url = new URL("/x/web-interface/search/type", "https://api.bilibili.com");
    url.search = new URLSearchParams({
      search_type: "video",
      keyword: normalized,
      page_size: String(safeLimit(limit)),
      tids: "3",
    }).toString();
    const data = await this.request(url);
    const items = arrayAt(recordAt(asRecord(data), "data"), "result");
    return items.map(toBilibiliVideoTrack).filter(isTrack);
  }

  async getTrack(id: string): Promise<ExternalCatalogTrack | undefined> {
    if (/^au\d{1,16}$/i.test(id)) {
      const sid = id.slice(2);
      const url = new URL("/audio/music-service-c/web/song/info", "https://www.bilibili.com");
      url.search = new URLSearchParams({ sid }).toString();
      const data = await this.request(url);
      return toBilibiliAudioTrack(recordAt(asRecord(data), "data"), id.toLowerCase()) ?? undefined;
    }
    if (/^BV[0-9A-Za-z]{10}$/.test(id)) {
      const url = new URL("/x/web-interface/view", "https://api.bilibili.com");
      url.search = new URLSearchParams({ bvid: id }).toString();
      const data = await this.request(url);
      return toBilibiliVideoTrack(recordAt(asRecord(data), "data")) ?? undefined;
    }
    return undefined;
  }

  private request(url: URL): Promise<unknown> {
    return requestCatalogJson(
      this.provider,
      "B站音乐",
      this.httpClient,
      {
        url: url.toString(),
        headers: {
          Accept: "application/json",
          Referer: "https://www.bilibili.com/",
          "User-Agent": USER_AGENT,
        },
        timeoutMs: this.timeoutMs,
      },
    );
  }
}

export class YoutubeMusicCatalog implements ExternalMusicCatalog {
  readonly provider = "youtube" as const;
  private readonly httpClient: CatalogHttpClient;
  private readonly timeoutMs: number;
  private readonly proxyUrl?: string | (() => string | undefined);

  constructor(options: ExternalCatalogOptions = {}) {
    this.httpClient = options.httpClient ?? defaultHttpClient;
    this.timeoutMs = positiveTimeout(options.timeoutMs);
    this.proxyUrl = options.proxyUrl;
  }

  async searchTracks(_query: string, _limit: number): Promise<ExternalCatalogTrack[]> {
    throw new UserVisibleError(
      "YouTube / YouTube Music 请直接发送单曲或视频链接（如 https://music.youtube.com/watch?v=...）；关键词搜歌可直接发歌名或指定 Apple Music / 网易云 / QQ音乐 / 酷狗 / 酷我。",
      "YOUTUBE_SEARCH_UNSUPPORTED",
    );
  }

  async getTrack(id: string): Promise<ExternalCatalogTrack | undefined> {
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return undefined;
    const watchUrl = `https://www.youtube.com/watch?v=${id}`;
    const url = new URL("/oembed", "https://www.youtube.com");
    url.search = new URLSearchParams({ url: watchUrl, format: "json" }).toString();
    const rawProxy = typeof this.proxyUrl === "function" ? this.proxyUrl() : this.proxyUrl;
    const data = await requestCatalogJson(
      this.provider,
      "YouTube Music",
      this.httpClient,
      {
        url: url.toString(),
        headers: {
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        timeoutMs: this.timeoutMs,
        proxy: toAxiosProxyConfig(rawProxy),
      },
    );
    return toYoutubeTrack(asRecord(data), id) ?? undefined;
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
    proxy: request.proxy ?? false,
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
      `${provider.toUpperCase()}_MUSIC_NETWORK`,
      { cause: error },
    );
  }
  if (!Number.isInteger(response.status) || response.status < 200 || response.status >= 300) {
    throw new UserVisibleError(
      `${label}查询暂时失败（HTTP ${safeStatus(response.status)}），请稍后再试。`,
      `${provider.toUpperCase()}_MUSIC_UPSTREAM`,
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

function toAppleTrack(value: unknown): ExternalCatalogTrack | null {
  const track = asRecord(value);
  if (track?.wrapperType && track.wrapperType !== "track") return null;
  const id = identifier(track?.trackId);
  const name = text(track?.trackName);
  const artistRaw = text(track?.artistName);
  if (!id || !name || !artistRaw) return null;
  const artists = splitArtistNames(artistRaw);
  if (artists.length === 0) return null;
  const externalUrl = text(track?.trackViewUrl) ?? `https://music.apple.com/song/${encodeURIComponent(id)}`;
  return {
    provider: "apple",
    id,
    name,
    durationMs: nonNegativeNumber(track?.trackTimeMillis),
    artists,
    album: text(track?.collectionName),
    externalUrl,
  };
}

function toKugouSearchTrack(value: unknown): ExternalCatalogTrack | null {
  const track = asRecord(value);
  const hash = text(track?.hash)?.toUpperCase();
  const name = text(track?.songname ?? track?.songname_original);
  const singerRaw = text(track?.singername);
  if (!hash || !/^[A-F0-9]{32}$/.test(hash) || !name || !singerRaw) return null;
  const artists = splitArtistNames(singerRaw);
  if (artists.length === 0) return null;
  return {
    provider: "kugou",
    id: hash,
    name,
    durationMs: nonNegativeNumber(track?.duration) * 1_000,
    artists,
    album: text(track?.album_name),
    externalUrl: `https://www.kugou.com/song/#hash=${encodeURIComponent(hash)}`,
  };
}

function toKugouInfoTrack(value: unknown, hash: string): ExternalCatalogTrack | null {
  const track = asRecord(value);
  const name = text(track?.songName ?? track?.fileName);
  const singerRaw = text(track?.singerName ?? track?.choricSinger);
  if (!name || !singerRaw) return null;
  const artists = splitArtistNames(singerRaw);
  if (artists.length === 0) return null;
  return {
    provider: "kugou",
    id: hash,
    name,
    durationMs: nonNegativeNumber(track?.timeLength) * 1_000,
    artists,
    externalUrl: `https://www.kugou.com/song/#hash=${encodeURIComponent(hash)}`,
  };
}

function toKuwoSearchTrack(value: unknown): ExternalCatalogTrack | null {
  const track = asRecord(value);
  const rawRid = text(track?.MUSICRID ?? track?.DC_TARGETID);
  const id = rawRid?.replace(/^MUSIC_/i, "");
  const name = text(track?.SONGNAME ?? track?.NAME);
  const artistRaw = text(track?.ARTIST);
  if (!id || !/^\d{1,20}$/.test(id) || !name || !artistRaw) return null;
  const artists = splitArtistNames(artistRaw);
  if (artists.length === 0) return null;
  const durationSeconds = parseNumericField(track?.DURATION);
  return {
    provider: "kuwo",
    id,
    name,
    durationMs: durationSeconds * 1_000,
    artists,
    album: text(track?.ALBUM),
    externalUrl: `https://www.kuwo.cn/play_detail/${encodeURIComponent(id)}`,
  };
}

function toKuwoDetailTrack(
  value: Record<string, unknown> | undefined,
  id: string,
): ExternalCatalogTrack | null {
  if (!value) return null;
  const name = text(value.songName);
  const artistRaw = text(value.artist);
  if (!name || !artistRaw) return null;
  const artists = splitArtistNames(artistRaw);
  if (artists.length === 0) return null;
  return {
    provider: "kuwo",
    id,
    name,
    durationMs: parseNumericField(value.duration) * 1_000,
    artists,
    album: text(value.album),
    externalUrl: `https://www.kuwo.cn/play_detail/${encodeURIComponent(id)}`,
  };
}

function toBilibiliAudioTrack(
  value: Record<string, unknown> | undefined,
  id: string,
): ExternalCatalogTrack | null {
  if (!value) return null;
  const rawTitle = text(value.title);
  const rawAuthor = text(value.author ?? value.uname);
  if (!rawTitle) return null;
  const parsed = parseVideoMusicTitle(rawTitle, rawAuthor);
  if (!parsed) return null;
  return {
    provider: "bilibili",
    id,
    name: parsed.name,
    durationMs: parseNumericField(value.duration) * 1_000,
    artists: parsed.artists,
    externalUrl: `https://www.bilibili.com/audio/${encodeURIComponent(id)}`,
  };
}

function toBilibiliVideoTrack(value: unknown): ExternalCatalogTrack | null {
  const item = asRecord(value);
  const bvid = text(item?.bvid);
  const rawTitle = text(item?.title);
  const ownerName = text(asRecord(item?.owner)?.name ?? item?.author);
  if (!bvid || !/^BV[0-9A-Za-z]{10}$/.test(bvid) || !rawTitle) return null;
  const parsed = parseVideoMusicTitle(rawTitle, ownerName);
  if (!parsed) return null;
  const durationSeconds = typeof item?.duration === "string"
    ? parseColonDurationSeconds(item.duration)
    : parseNumericField(item?.duration);
  return {
    provider: "bilibili",
    id: bvid,
    name: parsed.name,
    durationMs: durationSeconds * 1_000,
    artists: parsed.artists,
    externalUrl: `https://www.bilibili.com/video/${encodeURIComponent(bvid)}`,
  };
}

function toYoutubeTrack(
  value: Record<string, unknown> | undefined,
  videoId: string,
): ExternalCatalogTrack | null {
  if (!value) return null;
  const rawTitle = text(value.title);
  const rawAuthor = text(value.author_name)?.replace(/\s*-\s*Topic$/i, "").trim();
  if (!rawTitle) return null;
  const parsed = parseVideoMusicTitle(rawTitle, rawAuthor);
  if (!parsed) return null;
  return {
    provider: "youtube",
    id: videoId,
    name: parsed.name,
    durationMs: 0,
    artists: parsed.artists,
    externalUrl: `https://music.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
  };
}

/**
 * Extracts canonical song title + artist(s) from video titles such as
 * "周杰伦 - 晴天 (Official MV)", "【MV】陈奕迅《富士山下》", or YouTube Topic entries.
 */
export function parseVideoMusicTitle(
  rawTitle: string,
  fallbackAuthor?: string,
): { name: string; artists: string[] } | null {
  const cleaned = rawTitle
    .replace(/【[^】]*(?:mv|pv|官方|高清|无损|纯享|现场|live|歌词|audio|video|music)[^】]*】/gi, " ")
    .replace(/\[[^\]]*(?:mv|pv|official|audio|video|lyrics|hd|4k|hq)[^\]]*\]/gi, " ")
    .replace(/\((?:official\s+)?(?:music\s+)?(?:video|audio|mv|lyric\s*video|hd|4k)\)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;

  // Pattern 1: "Artist《Title》" or "《Title》- Artist"
  const bookTitleMatch = cleaned.match(/^([^《》]{1,40})《([^《》]{1,80})》/);
  if (bookTitleMatch?.[1] && bookTitleMatch?.[2]) {
    const artist = bookTitleMatch[1].replace(/[-—–/|·]+$/g, "").trim();
    const title = bookTitleMatch[2].trim();
    if (title && artist) {
      return { name: title, artists: splitArtistNames(artist) };
    }
  }
  const reverseBookMatch = cleaned.match(/《([^《》]{1,80})》\s*[-—–/|]\s*(.{1,40})$/);
  if (reverseBookMatch?.[1] && reverseBookMatch?.[2]) {
    return {
      name: reverseBookMatch[1].trim(),
      artists: splitArtistNames(reverseBookMatch[2]),
    };
  }

  // Pattern 2: "Artist - Title"
  const dashMatch = cleaned.match(/^(.{1,50}?)\s+[-—–]\s+(.{1,100})$/);
  if (dashMatch?.[1] && dashMatch?.[2]) {
    return {
      name: dashMatch[2].trim(),
      artists: splitArtistNames(dashMatch[1]),
    };
  }

  // Pattern 3: fallback to channel/uploader name (e.g. YouTube Music "- Topic" or official artist channel)
  const author = fallbackAuthor?.replace(/\s*(?:VEVO|Official|官方频道)$/i, "").trim();
  if (author) {
    return { name: cleaned, artists: splitArtistNames(author) };
  }
  return null;
}

function splitArtistNames(raw: string): string[] {
  return raw
    .split(/\s*(?:、|\/|&|＆|,|，|\bfeat\.?\b|\bft\.?\b|\bx\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseLooseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    try {
      return JSON.parse(value.replace(/'/g, "\""));
    } catch {
      return undefined;
    }
  }
}

function parseNumericField(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    return Math.max(0, Number(value.trim()));
  }
  return 0;
}

function parseColonDurationSeconds(value: string): number {
  const parts = value.trim().split(":").map((part) => Number(part));
  if (parts.some((num) => !Number.isFinite(num) || num < 0)) return 0;
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  return 0;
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
