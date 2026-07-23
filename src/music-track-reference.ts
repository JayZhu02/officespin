import { parseSpotifyTrackReference } from "./spotify-track-reference.js";

export type MusicTrackProvider = "spotify" | "netease" | "qq";

export interface MusicTrackReference {
  provider: MusicTrackProvider;
  id: string;
}

const NETEASE_TRACK_ID = /^\d{1,20}$/;
const QQ_TRACK_ID = /^[A-Za-z0-9]{10,32}$/;
const NETEASE_HOSTS = new Set(["music.163.com", "y.music.163.com"]);
const QQ_HOSTS = new Set(["y.qq.com", "i.y.qq.com"]);

/** Parses supported Spotify, 网易云音乐, and QQ 音乐 single-track links. */
export function parseMusicTrackReference(value: string): MusicTrackReference | null {
  const spotifyId = parseSpotifyTrackReference(value);
  if (spotifyId) return { provider: "spotify", id: spotifyId };

  const url = safeHttpsUrl(value);
  if (!url) return null;

  if (NETEASE_HOSTS.has(url.hostname)) {
    const id = neteaseTrackId(url);
    return id ? { provider: "netease", id } : null;
  }

  if (QQ_HOSTS.has(url.hostname)) {
    const id = qqTrackId(url);
    return id ? { provider: "qq", id } : null;
  }

  return null;
}

export function isMusicTrackReference(value: string): boolean {
  return parseMusicTrackReference(value) !== null;
}

function safeHttpsUrl(value: string): URL | null {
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
  ) return null;
  return url;
}

function neteaseTrackId(url: URL): string | null {
  const directPath = url.pathname.match(/^\/(?:[mf]\/)?song(?:\/(\d+))?\/?$/i);
  const directId = directPath?.[1] ?? url.searchParams.get("id");
  if (directPath && directId && NETEASE_TRACK_ID.test(directId)) return directId;

  const hash = url.hash.replace(/^#\/?/, "/");
  if (!hash) return null;
  let hashUrl: URL;
  try {
    hashUrl = new URL(hash, "https://music.163.com");
  } catch {
    return null;
  }
  const hashPath = hashUrl.pathname.match(/^\/(?:[mf]\/)?song(?:\/(\d+))?\/?$/i);
  const hashId = hashPath?.[1] ?? hashUrl.searchParams.get("id");
  return hashPath && hashId && NETEASE_TRACK_ID.test(hashId) ? hashId : null;
}

function qqTrackId(url: URL): string | null {
  const queryId = url.searchParams.get("songmid");
  if (/^\/v8\/playsong\.html$/i.test(url.pathname) && queryId && QQ_TRACK_ID.test(queryId)) {
    return queryId;
  }

  const detailPath = url.pathname.match(
    /^\/n\/ryqq(?:_v2)?\/songDetail\/([A-Za-z0-9]{10,32})\/?$/i,
  );
  if (detailPath?.[1]) return detailPath[1];

  const legacyPath = url.pathname.match(
    /^\/(?:n\/yqq|portal)\/song\/([A-Za-z0-9]{10,32})(?:\.html)?\/?$/i,
  );
  return legacyPath?.[1] ?? null;
}
