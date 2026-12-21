import axios, { type AxiosProxyConfig } from "axios";

import { parseMusicTrackReference } from "./music-track-reference.js";

const SHORT_LINK_TIMEOUT_MS = 5_000;
const MAX_REDIRECT_HOPS = 3;
const USER_AGENT = "OfficeSpin/0.1 music-share-resolver";

const ALLOWED_SHORT_HOSTS = new Set([
  "163cn.tv",
  "y.music.163.com",
  "c6.y.qq.com",
  "c.y.qq.com",
  "b23.tv",
  "bili2233.cn",
  "t1.kugou.com",
  "t2.kugou.com",
  "t3.kugou.com",
  "t4.kugou.com",
  "m.kugou.com",
  "spotify.link",
  "spoti.fi",
  "youtu.be",
]);

const OVERSEAS_SHORT_HOSTS = new Set([
  "spotify.link",
  "spoti.fi",
  "youtu.be",
]);

export interface ShortLinkRedirectResponse {
  status: number;
  location?: string;
}

export type ShortLinkHttpClient = (
  url: string,
  options: { timeoutMs: number; proxy?: AxiosProxyConfig },
) => Promise<ShortLinkRedirectResponse>;

export interface ResolveShortMusicUrlOptions {
  httpClient?: ShortLinkHttpClient;
  proxyUrl?: string | (() => string | undefined);
  timeoutMs?: number;
}

/**
 * Extracts the first `https://` URL embedded inside mobile app share copy,
 * stripping common trailing punctuation (e.g. Chinese brackets, quotes, commas).
 */
export function extractEmbeddedMusicUrl(rawText: string): string | null {
  const match = rawText.match(/https:\/\/[^\s<>"'()（）【】《》,，。!！?？;；]+/i);
  if (!match) return null;
  return match[0].replace(/[.,;:!?)\]）】》'"`]+$/, "");
}

/**
 * Returns true if the URL points to a whitelisted music app short-link domain
 * that safely redirects to a canonical single-track URL.
 */
export function isAllowedMusicShortUrl(rawUrl: string): boolean {
  const url = safePublicHttpsUrl(rawUrl);
  if (!url) return false;
  return ALLOWED_SHORT_HOSTS.has(url.hostname.toLowerCase());
}

/**
 * Returns true when raw chat text contains either a direct canonical track URL
 * or a whitelisted mobile music short link (even surrounded by share copy).
 */
export function containsMusicShareUrl(rawText: string): boolean {
  const url = extractEmbeddedMusicUrl(rawText);
  if (!url) return false;
  return parseMusicTrackReference(url) !== null || isAllowedMusicShortUrl(url);
}

/**
 * Resolves a whitelisted mobile music short link by following up to 3 HTTPS
 * redirects manually (no auto-redirect, blocking non-HTTPS and private hosts).
 */
export async function resolveShortMusicUrl(
  rawUrl: string,
  options: ResolveShortMusicUrlOptions = {},
): Promise<string | null> {
  const initial = safePublicHttpsUrl(rawUrl);
  if (!initial || !ALLOWED_SHORT_HOSTS.has(initial.hostname.toLowerCase())) {
    return null;
  }

  const httpClient = options.httpClient ?? defaultShortLinkClient;
  const timeoutMs = options.timeoutMs ?? SHORT_LINK_TIMEOUT_MS;
  let current = initial.toString();

  for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop += 1) {
    if (parseMusicTrackReference(current)) return current;

    const currentUrl = safePublicHttpsUrl(current);
    if (!currentUrl) return null;
    const rawProxy = OVERSEAS_SHORT_HOSTS.has(currentUrl.hostname.toLowerCase())
      ? (typeof options.proxyUrl === "function" ? options.proxyUrl() : options.proxyUrl)
      : undefined;
    const proxy = toAxiosProxyConfig(rawProxy);

    let response: ShortLinkRedirectResponse;
    try {
      response = await httpClient(current, { timeoutMs, proxy });
    } catch {
      return null;
    }

    if (response.status < 300 || response.status >= 400 || !response.location) {
      return parseMusicTrackReference(current) ? current : null;
    }

    let nextUrl: URL;
    try {
      nextUrl = new URL(response.location, current);
    } catch {
      return null;
    }
    const safeNext = safePublicHttpsUrl(nextUrl.toString());
    if (!safeNext) return null;
    current = safeNext.toString();
    if (parseMusicTrackReference(current)) return current;
  }

  return parseMusicTrackReference(current) ? current : null;
}

/**
 * Fallback metadata parser for mobile share copy such as:
 * - "分享周杰伦的单曲《晴天》: https://163cn.tv/xxxx (@网易云音乐)"
 * - "分享单曲《稻香》 https://c6.y.qq.com/..."
 * - "【周杰伦 - 夜曲】 https://b23.tv/..."
 */
export function extractShareTextFallbackQuery(rawText: string): string | null {
  const withoutUrls = rawText
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\(@[^)]+\)/g, " ")
    .replace(/（@[^）]+）/g, " ")
    .replace(/来自(?:网易云音乐|QQ音乐|酷狗音乐|酷我音乐|哔哩哔哩|B站|Apple Music|Spotify)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!withoutUrls) return null;

  const artistTrackMatch = withoutUrls.match(
    /分享\s*([^《》:：]{1,36}?)\s*的(?:单曲|歌曲|音乐)\s*《([^《》]{1,80})》/,
  );
  if (artistTrackMatch?.[1] && artistTrackMatch?.[2]) {
    return `${artistTrackMatch[2].trim()} ${artistTrackMatch[1].trim()}`;
  }

  const bookTrackMatch = withoutUrls.match(/《([^《》]{1,80})》(?:\s*[-—–]\s*([^\s:：]{1,36}))?/);
  if (bookTrackMatch?.[1]) {
    return bookTrackMatch[2]
      ? `${bookTrackMatch[1].trim()} ${bookTrackMatch[2].trim()}`
      : bookTrackMatch[1].trim();
  }

  const bracketMatch = withoutUrls.match(/【([^【】]{2,80})】/);
  if (bracketMatch?.[1]) {
    return bracketMatch[1].trim();
  }

  return null;
}

async function defaultShortLinkClient(
  url: string,
  options: { timeoutMs: number; proxy?: AxiosProxyConfig },
): Promise<ShortLinkRedirectResponse> {
  const response = await axios.request({
    url,
    method: "GET",
    maxRedirects: 0,
    timeout: options.timeoutMs,
    proxy: options.proxy ?? false,
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,*/*",
    },
    responseType: "stream",
    validateStatus: () => true,
  });
  // Immediately close body stream; we only inspect redirect Location headers.
  if (response.data && typeof (response.data as { destroy?: () => void }).destroy === "function") {
    (response.data as { destroy: () => void }).destroy();
  }
  const rawLocation = response.headers?.location;
  const location = typeof rawLocation === "string"
    ? rawLocation
    : Array.isArray(rawLocation) && typeof rawLocation[0] === "string"
      ? rawLocation[0]
      : undefined;
  return { status: response.status, location };
}

function safePublicHttpsUrl(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:"
    || (url.port !== "" && url.port !== "443")
    || url.username !== ""
    || url.password !== ""
  ) {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (
    !host
    || host === "localhost"
    || host.endsWith(".local")
    || host.endsWith(".internal")
    || /^127\./.test(host)
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || /^169\.254\./.test(host)
    || host.startsWith("[")
    || host === "0.0.0.0"
  ) {
    return null;
  }
  return url;
}

export function toAxiosProxyConfig(proxyUrl: string | undefined): AxiosProxyConfig | undefined {
  const trimmed = proxyUrl?.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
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
  } catch {
    return undefined;
  }
}
