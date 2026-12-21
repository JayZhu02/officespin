import axios, { type AxiosProxyConfig } from "axios";

import {
  expandArtistAliases,
  toSimplifiedChinese,
  toTraditionalChinese,
} from "./chinese-music-matching.js";
import type { LyricsLineView, LyricsResponse } from "./control-api.js";
import { toAxiosProxyConfig } from "./music-share-resolver.js";

const DEFAULT_TIMEOUT_MS = 3_500;
const POSITIVE_CACHE_TTL_MS = 6 * 60 * 60 * 1_000;
const NEGATIVE_CACHE_TTL_MS = 30 * 60 * 1_000;
const MAX_CACHE_ENTRIES = 200;
const USER_AGENT = "OfficeSpin/0.1 synced-lyrics-resolver";

export interface LyricsHttpRequest {
  url: string;
  timeoutMs: number;
  proxy?: AxiosProxyConfig;
}

export interface LyricsHttpResponse {
  status: number;
  data: unknown;
}

export type LyricsHttpClient = (request: LyricsHttpRequest) => Promise<LyricsHttpResponse>;

export interface LyricsServiceOptions {
  httpClient?: LyricsHttpClient;
  proxyUrl?: string | (() => string | undefined);
  timeoutMs?: number;
  now?: () => number;
}

interface CacheEntry {
  value: LyricsResponse;
  expiresAt: number;
}

interface LrclibRecord {
  syncedLyrics?: unknown;
  plainLyrics?: unknown;
  duration?: unknown;
  trackName?: unknown;
  artistName?: unknown;
}

/**
 * Parses standard LRC timestamps (`[mm:ss.xx]` / `[mm:ss.xxx]`) including
 * multi-timestamp chorus lines into chronologically sorted synced lines.
 */
export function parseLrcLyrics(rawLrc: string): LyricsLineView[] {
  const lines: LyricsLineView[] = [];
  const timeTagRegex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const rawLine of rawLrc.split(/\r?\n/)) {
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    timeTagRegex.lastIndex = 0;
    while ((match = timeTagRegex.exec(rawLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fractionRaw = match[3] ?? "0";
      const fractionMs = fractionRaw.length === 3
        ? Number(fractionRaw)
        : fractionRaw.length === 2
          ? Number(fractionRaw) * 10
          : Number(fractionRaw) * 100;
      if (Number.isFinite(minutes) && Number.isFinite(seconds) && Number.isFinite(fractionMs)) {
        timestamps.push(minutes * 60_000 + seconds * 1_000 + fractionMs);
      }
    }
    if (timestamps.length === 0) continue;
    const text = rawLine.replace(timeTagRegex, "").trim();
    if (!text) continue;
    for (const timeMs of timestamps) {
      lines.push({ timeMs, text });
    }
  }

  return lines.sort((left, right) => left.timeMs - right.timeMs);
}

/**
 * Fetches public synced/plain lyrics from LRCLIB with in-memory LRU caching,
 * optional proxy reuse, and Simplified/Traditional Chinese fallback queries.
 */
export class LyricsService {
  private readonly httpClient: LyricsHttpClient;
  private readonly proxyUrl?: string | (() => string | undefined);
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: LyricsServiceOptions = {}) {
    this.httpClient = options.httpClient ?? defaultLyricsHttpClient;
    this.proxyUrl = options.proxyUrl;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }

  async lookup(params: {
    trackName: string;
    artistName: string;
    durationMs?: number;
  }): Promise<LyricsResponse> {
    const trackName = params.trackName.trim();
    const artistName = params.artistName.trim();
    if (!trackName) return emptyLyricsResponse();

    const durationSec = typeof params.durationMs === "number" && params.durationMs > 0
      ? Math.round(params.durationMs / 1_000)
      : undefined;
    const cacheKey = `${trackName.toLowerCase()}|${artistName.toLowerCase()}|${durationSec ?? 0}`;
    const now = this.now();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached.value;
    }
    if (cached) this.cache.delete(cacheKey);

    const result = await this.fetchFromLrclib(trackName, artistName, durationSec);
    this.writeCache(
      cacheKey,
      result,
      now + (result.found ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS),
    );
    return result;
  }

  private async fetchFromLrclib(
    trackName: string,
    artistName: string,
    durationSec: number | undefined,
  ): Promise<LyricsResponse> {
    const rawProxy = typeof this.proxyUrl === "function" ? this.proxyUrl() : this.proxyUrl;
    const proxy = toAxiosProxyConfig(rawProxy);
    const primaryArtist = artistName.split(/[、/,&]/)[0]?.trim() ?? artistName;

    // 1. Direct lookup with normalized track + primary artist.
    const directCandidates = buildDirectCandidates(trackName, primaryArtist);
    for (const candidate of directCandidates) {
      const url = new URL("/api/get", "https://lrclib.net");
      const query = new URLSearchParams({
        track_name: candidate.track,
        ...(candidate.artist ? { artist_name: candidate.artist } : {}),
        ...(durationSec ? { duration: String(durationSec) } : {}),
      });
      url.search = query.toString();
      const record = await this.getJson<LrclibRecord>(url.toString(), proxy);
      const parsed = record ? toLyricsResponse(record) : null;
      if (parsed?.found) return parsed;
    }

    // 2. Search fallback picking the best synced / duration-aligned candidate.
    const simplifiedTrack = toSimplifiedChinese(trackName);
    const searchUrl = new URL("/api/search", "https://lrclib.net");
    searchUrl.search = new URLSearchParams({
      q: primaryArtist ? `${simplifiedTrack} ${primaryArtist}` : simplifiedTrack,
    }).toString();
    const records = await this.getJson<LrclibRecord[]>(searchUrl.toString(), proxy);
    if (Array.isArray(records) && records.length > 0) {
      const ranked = records
        .map((record) => ({
          record,
          response: toLyricsResponse(record),
          score: scoreSearchRecord(record, durationSec),
        }))
        .filter((entry) => entry.response.found)
        .sort((left, right) => right.score - left.score);
      if (ranked[0]) return ranked[0].response;
    }

    return emptyLyricsResponse();
  }

  private async getJson<T>(url: string, proxy?: AxiosProxyConfig): Promise<T | null> {
    try {
      const response = await this.httpClient({
        url,
        timeoutMs: this.timeoutMs,
        proxy,
      });
      if (response.status < 200 || response.status >= 300) return null;
      return response.data as T;
    } catch {
      return null;
    }
  }

  private writeCache(key: string, value: LyricsResponse, expiresAt: number): void {
    this.cache.delete(key);
    this.cache.set(key, { value, expiresAt });
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}

function buildDirectCandidates(
  trackName: string,
  artistName: string,
): Array<{ track: string; artist: string }> {
  const candidates: Array<{ track: string; artist: string }> = [];
  const seen = new Set<string>();
  const add = (track: string, artist: string) => {
    const t = track.trim();
    const a = artist.trim();
    if (!t) return;
    const key = `${t.toLowerCase()}|${a.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ track: t, artist: a });
  };

  const simplifiedTrack = toSimplifiedChinese(trackName);
  const traditionalTrack = toTraditionalChinese(trackName);
  const artistAliases = artistName ? expandArtistAliases(artistName) : [""];

  add(trackName, artistName);
  add(simplifiedTrack, artistAliases[0] ?? artistName);
  if (traditionalTrack !== simplifiedTrack) {
    add(traditionalTrack, artistAliases[0] ?? artistName);
  }
  if (artistAliases[1]) {
    add(simplifiedTrack, artistAliases[1]);
  }
  return candidates.slice(0, 3);
}

function scoreSearchRecord(record: LrclibRecord, targetDurationSec: number | undefined): number {
  let score = 0;
  if (typeof record.syncedLyrics === "string" && record.syncedLyrics.trim()) score += 50;
  if (typeof record.duration === "number" && targetDurationSec) {
    const diff = Math.abs(record.duration - targetDurationSec);
    if (diff <= 3) score += 30;
    else if (diff <= 10) score += 15;
    else if (diff > 30) score -= 25;
  }
  return score;
}

function toLyricsResponse(record: LrclibRecord): LyricsResponse {
  const rawSynced = typeof record.syncedLyrics === "string" ? record.syncedLyrics.trim() : "";
  const rawPlain = typeof record.plainLyrics === "string" ? record.plainLyrics.trim() : "";
  const lines = rawSynced ? parseLrcLyrics(rawSynced) : [];
  if (lines.length > 0) {
    return {
      found: true,
      synced: true,
      lines,
      plainLyrics: rawPlain || lines.map((line) => line.text).join("\n"),
      source: "lrclib",
    };
  }
  if (rawPlain) {
    return {
      found: true,
      synced: false,
      lines: [],
      plainLyrics: rawPlain,
      source: "lrclib",
    };
  }
  return emptyLyricsResponse();
}

function emptyLyricsResponse(): LyricsResponse {
  return {
    found: false,
    synced: false,
    lines: [],
    plainLyrics: null,
    source: null,
  };
}

async function defaultLyricsHttpClient(request: LyricsHttpRequest): Promise<LyricsHttpResponse> {
  const response = await axios.get<unknown>(request.url, {
    timeout: request.timeoutMs,
    proxy: request.proxy ?? false,
    headers: {
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    validateStatus: () => true,
  });
  return { status: response.status, data: response.data };
}
