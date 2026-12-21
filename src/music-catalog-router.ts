import {
  buildSpotifyQueryVariants,
  containsHanScript,
  expandArtistAliases,
  toSimplifiedChinese,
} from "./chinese-music-matching.js";
import { UserVisibleError } from "./errors.js";
import {
  AppleMusicCatalog,
  BilibiliMusicCatalog,
  KugouMusicCatalog,
  KuwoMusicCatalog,
  NeteaseMusicCatalog,
  QqMusicCatalog,
  YoutubeMusicCatalog,
  type ExternalCatalogTrack,
  type ExternalMusicCatalog,
} from "./external-music-catalog.js";
import {
  extractEmbeddedMusicUrl,
  extractShareTextFallbackQuery,
  isAllowedMusicShortUrl,
  resolveShortMusicUrl,
  type ShortLinkHttpClient,
} from "./music-share-resolver.js";
import { parseMusicTrackReference } from "./music-track-reference.js";
import { hasStrongTrackMatch, rankTracks } from "./track-ranking.js";
import type {
  ExternalMusicProvider,
  SpotifyTrack,
} from "./spotify-types.js";

const SOURCE_SEARCH_LIMIT = 5;
const MATCH_CONCURRENCY = 2;

export interface SpotifyCatalogPort {
  searchTracks(query: string, allowExplicit: boolean, limit?: number): Promise<SpotifyTrack[]>;
  resolveTrack(input: string, allowExplicit: boolean): Promise<SpotifyTrack>;
}

export type MusicCatalogPort = SpotifyCatalogPort;

export interface CatalogScopedQuery {
  provider: ExternalMusicProvider;
  query: string;
}

export interface MusicCatalogRouterOptions {
  catalogs?: Partial<Record<ExternalMusicProvider, ExternalMusicCatalog>>;
  /** Optional proxy URL (or getter) used for overseas metadata APIs & short links. */
  proxyUrl?: string | (() => string | undefined);
  /** Injectable HTTP client for short-link redirect tests. */
  shortLinkHttpClient?: ShortLinkHttpClient;
}

/**
 * Adds multi-platform catalog discovery & mobile share-link expansion while
 * keeping Spotify Connect as the playback authority.
 */
export class MusicCatalogRouter implements MusicCatalogPort {
  private readonly catalogs: Record<ExternalMusicProvider, ExternalMusicCatalog>;
  private readonly proxyUrl?: string | (() => string | undefined);
  private readonly shortLinkHttpClient?: ShortLinkHttpClient;

  constructor(
    private readonly spotify: SpotifyCatalogPort,
    options: MusicCatalogRouterOptions = {},
  ) {
    this.proxyUrl = options.proxyUrl;
    this.shortLinkHttpClient = options.shortLinkHttpClient;
    this.catalogs = {
      netease: options.catalogs?.netease ?? new NeteaseMusicCatalog(),
      qq: options.catalogs?.qq ?? new QqMusicCatalog(),
      apple: options.catalogs?.apple ?? new AppleMusicCatalog({ proxyUrl: options.proxyUrl }),
      kugou: options.catalogs?.kugou ?? new KugouMusicCatalog(),
      kuwo: options.catalogs?.kuwo ?? new KuwoMusicCatalog(),
      bilibili: options.catalogs?.bilibili ?? new BilibiliMusicCatalog(),
      youtube: options.catalogs?.youtube ?? new YoutubeMusicCatalog({ proxyUrl: options.proxyUrl }),
    };
  }

  async searchTracks(
    query: string,
    allowExplicit: boolean,
    limit = 5,
  ): Promise<SpotifyTrack[]> {
    const resolvedLink = await this.extractOrExpandTrackUrl(query);
    if (resolvedLink) return [await this.resolveTrack(resolvedLink, allowExplicit)];

    // If input was mobile share copy whose short link expired, fall back to extracted title/artist.
    const shareFallback = extractEmbeddedMusicUrl(query)
      ? extractShareTextFallbackQuery(query)
      : null;
    const effectiveQuery = shareFallback ?? query;

    const scoped = parseCatalogScopedQuery(effectiveQuery);
    if (!scoped) return this.searchSpotifyWithChineseFallback(effectiveQuery, allowExplicit, limit);

    const safeLimit = clampLimit(limit);
    const catalog = this.catalogs[scoped.provider];
    const sourceTracks = await catalog.searchTracks(
      scoped.query,
      Math.min(SOURCE_SEARCH_LIMIT, safeLimit),
    );
    if (sourceTracks.length === 0) {
      throw new UserVisibleError(
        `${providerLabel(scoped.provider)}没有搜到“${scoped.query}”，请补充歌手或专辑名后再试。`,
        "CATALOG_TRACK_NOT_FOUND",
      );
    }

    const mapped = await mapWithConcurrency(
      sourceTracks,
      MATCH_CONCURRENCY,
      (track) => this.matchSpotifyTrack(track, allowExplicit),
    );
    const unique = uniqueTracks(mapped.filter((track): track is SpotifyTrack => Boolean(track)));
    if (unique.length === 0) throw unavailableOnSpotify(scoped.provider);
    return unique.slice(0, safeLimit);
  }

  async resolveTrack(input: string, allowExplicit: boolean): Promise<SpotifyTrack> {
    const expanded = await this.extractOrExpandTrackUrl(input);
    const targetInput = expanded ?? input;
    const reference = parseMusicTrackReference(targetInput);
    if (!reference) {
      const shareFallback = extractEmbeddedMusicUrl(input)
        ? extractShareTextFallbackQuery(input)
        : null;
      if (shareFallback) {
        const tracks = await this.searchSpotifyWithChineseFallback(shareFallback, allowExplicit, 5);
        if (tracks[0]) return tracks[0];
      }
      return this.spotify.resolveTrack(targetInput, allowExplicit);
    }
    if (reference.provider === "spotify") {
      return this.spotify.resolveTrack(targetInput, allowExplicit);
    }

    const sourceTrack = await this.catalogs[reference.provider].getTrack(reference.id);
    if (!sourceTrack) {
      throw new UserVisibleError(
        `没有找到这首${providerLabel(reference.provider)}歌曲，链接可能已失效。`,
        "CATALOG_TRACK_NOT_FOUND",
      );
    }
    const mapped = await this.matchSpotifyTrack(sourceTrack, allowExplicit);
    if (!mapped) throw unavailableOnSpotify(reference.provider, sourceTrack.name);
    return mapped;
  }

  private async extractOrExpandTrackUrl(input: string): Promise<string | null> {
    if (parseMusicTrackReference(input)) return input.trim();
    const embedded = extractEmbeddedMusicUrl(input);
    if (!embedded) return null;
    if (parseMusicTrackReference(embedded)) return embedded;
    if (isAllowedMusicShortUrl(embedded)) {
      return resolveShortMusicUrl(embedded, {
        httpClient: this.shortLinkHttpClient,
        proxyUrl: this.proxyUrl,
      });
    }
    return null;
  }

  private async searchSpotifyWithChineseFallback(
    query: string,
    allowExplicit: boolean,
    limit: number,
  ): Promise<SpotifyTrack[]> {
    const safeLimit = clampLimit(limit);
    const variants = buildSpotifyQueryVariants(query);
    const primaryQuery = variants[0] ?? query;

    let primaryTracks: SpotifyTrack[] = [];
    let primaryError: unknown;
    try {
      primaryTracks = await this.spotify.searchTracks(primaryQuery, allowExplicit, safeLimit);
    } catch (error) {
      if (
        error instanceof UserVisibleError
        && error.code === "TRACK_NOT_FOUND"
        && variants.length > 1
      ) {
        primaryError = error;
      } else {
        throw error;
      }
    }

    if (
      !primaryError
      && (variants.length <= 1 || hasStrongTrackMatch(query, primaryTracks))
    ) {
      return primaryTracks;
    }

    // Primary search missed or returned only weak matches for a Chinese query:
    // try Traditional Chinese & English artist-name variants and merge results.
    const merged: SpotifyTrack[] = [...primaryTracks];
    for (const variant of variants.slice(1, 3)) {
      try {
        const extra = await this.spotify.searchTracks(variant, allowExplicit, safeLimit);
        merged.push(...extra);
        if (hasStrongTrackMatch(query, merged)) {
          break;
        }
      } catch (error) {
        if (
          error instanceof UserVisibleError
          && new Set(["TRACK_NOT_FOUND", "EXPLICIT_ONLY"]).has(error.code)
        ) {
          continue;
        }
        throw error;
      }
    }

    const unique = uniqueTracks(merged);
    if (unique.length > 0) {
      return rankTracks(query, unique).slice(0, safeLimit);
    }

    // Last resort for Chinese queries that still returned 0 results on Spotify:
    // look up canonical title/artist metadata via NetEase and match back to Spotify.
    if (containsHanScript(query)) {
      try {
        const sourceTracks = await this.catalogs.netease.searchTracks(query, 3);
        if (sourceTracks.length > 0) {
          const mapped = await mapWithConcurrency(
            sourceTracks,
            MATCH_CONCURRENCY,
            (track) => this.matchSpotifyTrack(track, allowExplicit),
          );
          const matched = uniqueTracks(
            mapped.filter((track): track is SpotifyTrack => Boolean(track)),
          );
          if (matched.length > 0) {
            return matched.slice(0, safeLimit);
          }
        }
      } catch {
        // NetEase fallback is best-effort; preserve Spotify's original TRACK_NOT_FOUND.
      }
    }

    if (primaryError) throw primaryError;
    throw new UserVisibleError(
      `没有搜到“${query}”，可以换成“歌名 歌手”或“歌名 专辑名”再试。`,
      "TRACK_NOT_FOUND",
    );
  }

  private async matchSpotifyTrack(
    source: ExternalCatalogTrack,
    allowExplicit: boolean,
  ): Promise<SpotifyTrack | null> {
    const baseQuery = [source.name, ...source.artists.slice(0, 2)].join(" ");
    const variants = buildSpotifyQueryVariants(baseQuery).slice(0, 2);
    for (const query of variants) {
      let candidates: SpotifyTrack[];
      try {
        candidates = await this.spotify.searchTracks(query, allowExplicit, 10);
      } catch (error) {
        if (
          error instanceof UserVisibleError
          && new Set(["TRACK_NOT_FOUND", "EXPLICIT_ONLY"]).has(error.code)
        ) continue;
        throw error;
      }

      const candidate = selectBestMatch(source, candidates);
      if (candidate) return cloneWithSource(candidate, source);
    }
    return null;
  }
}

export function parseCatalogScopedQuery(value: string): CatalogScopedQuery | null {
  const input = value.trim();
  const patterns: Array<{ provider: ExternalMusicProvider; regex: RegExp }> = [
    {
      provider: "netease",
      regex: /^(?:\[?(?:网易云音乐|网易云|网易|163|netease)\]?)\s*(?:(?:[:：])\s*|\s+)(.+)$/i,
    },
    {
      provider: "qq",
      regex: /^(?:\[?(?:QQ\s*音乐|QQ|qqmusic)\]?)\s*(?:(?:[:：])\s*|\s+)(.+)$/i,
    },
    {
      provider: "apple",
      regex: /^(?:\[?(?:Apple\s*Music|苹果音乐|apple|itunes)\]?)\s*(?:(?:[:：])\s*|\s+)(.+)$/i,
    },
    {
      provider: "kugou",
      regex: /^(?:\[?(?:酷狗音乐|酷狗|kugou)\]?)\s*(?:(?:[:：])\s*|\s+)(.+)$/i,
    },
    {
      provider: "kuwo",
      regex: /^(?:\[?(?:酷我音乐|酷我|kuwo)\]?)\s*(?:(?:[:：])\s*|\s+)(.+)$/i,
    },
    {
      provider: "bilibili",
      regex: /^(?:\[?(?:B站音乐|B站|哔哩哔哩|bilibili|bili)\]?)\s*(?:(?:[:：])\s*|\s+)(.+)$/i,
    },
    {
      provider: "youtube",
      regex: /^(?:\[?(?:YouTube\s*Music|YouTube|油管|ytm|yt)\]?)\s*(?:(?:[:：])\s*|\s+)(.+)$/i,
    },
  ];
  for (const { provider, regex } of patterns) {
    const match = input.match(regex);
    if (match?.[1]?.trim()) return { provider, query: match[1].trim() };
  }
  return null;
}

export function providerLabel(provider: ExternalMusicProvider): string {
  switch (provider) {
    case "netease":
      return "网易云音乐";
    case "qq":
      return "QQ 音乐";
    case "apple":
      return "Apple Music";
    case "kugou":
      return "酷狗音乐";
    case "kuwo":
      return "酷我音乐";
    case "bilibili":
      return "B站音乐";
    case "youtube":
      return "YouTube Music";
  }
}

function selectBestMatch(
  source: ExternalCatalogTrack,
  candidates: readonly SpotifyTrack[],
): SpotifyTrack | null {
  let best: { track: SpotifyTrack; score: number } | undefined;
  for (const candidate of candidates) {
    const score = matchScore(source, candidate);
    if (score < 100) continue;
    if (!best || score > best.score) best = { track: candidate, score };
  }
  return best?.track ?? null;
}

function matchScore(source: ExternalCatalogTrack, candidate: SpotifyTrack): number {
  const sourceTitle = normalize(source.name);
  const candidateTitle = normalize(candidate.name);
  if (!sourceTitle || !candidateTitle) return Number.NEGATIVE_INFINITY;

  const exactTitle = sourceTitle === candidateTitle;
  let score: number;
  if (exactTitle) score = 80;
  else if (baseTitle(source.name) === baseTitle(candidate.name)) score = 45;
  else return Number.NEGATIVE_INFINITY;

  const sourceArtists = source.artists.map(normalize).filter(Boolean);
  const candidateArtists = candidate.artists.map((artist) => normalize(artist.name)).filter(Boolean);
  const artistScore = bestArtistScore(sourceArtists, candidateArtists);
  if (sourceArtists.length > 0 && artistScore === 0) return Number.NEGATIVE_INFINITY;
  score += artistScore;

  if (source.album && candidate.album?.name && normalize(source.album) === normalize(candidate.album.name)) {
    score += 15;
  }

  let durationScore = 0;
  if (source.durationMs > 0 && candidate.duration_ms > 0) {
    const difference = Math.abs(source.durationMs - candidate.duration_ms);
    if (difference <= 4_000) durationScore = 25;
    else if (difference <= 12_000) durationScore = 10;
  }
  if (!exactTitle && source.durationMs > 0 && durationScore < 25) return Number.NEGATIVE_INFINITY;
  score += durationScore;
  return score;
}

function bestArtistScore(source: readonly string[], candidate: readonly string[]): number {
  let best = 0;
  for (const leftRaw of source) {
    const leftAliases = expandArtistAliases(leftRaw);
    for (const rightRaw of candidate) {
      const rightAliases = expandArtistAliases(rightRaw);
      for (const left of leftAliases) {
        for (const right of rightAliases) {
          if (left === right) best = Math.max(best, 60);
          else if (left.length >= 2 && right.length >= 2 && (left.includes(right) || right.includes(left))) {
            best = Math.max(best, 45);
          }
        }
      }
    }
  }
  return best;
}

function normalize(value: string): string {
  return toSimplifiedChinese(value)
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN")
    .replace(/[\p{P}\p{S}\s]+/gu, "");
}

function baseTitle(value: string): string {
  return normalize(value.replace(/[（(\[【].*?[）)\]】]/gu, ""));
}

function cloneWithSource(track: SpotifyTrack, source: ExternalCatalogTrack): SpotifyTrack {
  return {
    ...track,
    artists: track.artists.map((artist) => ({ ...artist })),
    album: track.album
      ? { ...track.album, images: track.album.images?.map((image) => ({ ...image })) }
      : undefined,
    external_urls: track.external_urls ? { ...track.external_urls } : undefined,
    catalog_source: {
      provider: source.provider,
      id: source.id,
      name: source.name,
      artists: [...source.artists],
      externalUrl: source.externalUrl,
    },
  };
}

function uniqueTracks(tracks: readonly SpotifyTrack[]): SpotifyTrack[] {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    const key = track.uri || track.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
): Promise<Array<R | undefined>> {
  const results = new Array<R | undefined>(values.length);
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      const value = values[index];
      if (value !== undefined) results[index] = await mapper(value);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), values.length) }, () => worker()),
  );
  return results;
}

function clampLimit(value: number): number {
  return Math.max(1, Math.min(10, Math.trunc(Number.isFinite(value) ? value : 5)));
}

function unavailableOnSpotify(
  provider: ExternalMusicProvider,
  trackName?: string,
): UserVisibleError {
  const subject = trackName ? `“${trackName}”` : "这些结果";
  return new UserVisibleError(
    `${providerLabel(provider)}中找到了${subject}，但 Spotify 中没有可靠匹配的可播放版本。`,
    "CATALOG_TRACK_UNAVAILABLE_ON_SPOTIFY",
  );
}
