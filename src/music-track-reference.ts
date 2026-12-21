import { parseSpotifyTrackReference } from "./spotify-track-reference.js";

export type MusicTrackProvider =
  | "spotify"
  | "netease"
  | "qq"
  | "apple"
  | "kugou"
  | "kuwo"
  | "bilibili"
  | "youtube";

export interface MusicTrackReference {
  provider: MusicTrackProvider;
  id: string;
}

const NETEASE_TRACK_ID = /^\d{1,20}$/;
const QQ_TRACK_ID = /^[A-Za-z0-9]{10,32}$/;
const APPLE_TRACK_ID = /^\d{5,20}$/;
const KUGOU_HASH_ID = /^[A-Fa-f0-9]{32}$/;
const KUWO_TRACK_ID = /^\d{1,20}$/;
const BILIBILI_BVID = /^BV[0-9A-Za-z]{10}$/;
const BILIBILI_AUID = /^au\d{1,16}$/i;
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

const NETEASE_HOSTS = new Set(["music.163.com", "y.music.163.com"]);
const QQ_HOSTS = new Set(["y.qq.com", "i.y.qq.com"]);
const APPLE_HOSTS = new Set(["music.apple.com", "itunes.apple.com"]);
const KUGOU_HOSTS = new Set(["www.kugou.com", "m.kugou.com", "kugou.com"]);
const KUWO_HOSTS = new Set(["www.kuwo.cn", "m.kuwo.cn", "kuwo.cn"]);
const BILIBILI_HOSTS = new Set(["www.bilibili.com", "m.bilibili.com", "bilibili.com"]);
const YOUTUBE_HOSTS = new Set([
  "music.youtube.com",
  "www.youtube.com",
  "youtube.com",
  "m.youtube.com",
  "youtu.be",
]);

/**
 * Parses supported single-track links from Spotify, 网易云音乐, QQ 音乐,
 * Apple Music, 酷狗音乐, 酷我音乐, B站音乐/视频, and YouTube / YouTube Music.
 */
export function parseMusicTrackReference(value: string): MusicTrackReference | null {
  const spotifyId = parseSpotifyTrackReference(value);
  if (spotifyId) return { provider: "spotify", id: spotifyId };

  const url = safeHttpsUrl(value);
  if (!url) return null;

  const host = url.hostname.toLowerCase();

  if (NETEASE_HOSTS.has(host)) {
    const id = neteaseTrackId(url);
    return id ? { provider: "netease", id } : null;
  }

  if (QQ_HOSTS.has(host)) {
    const id = qqTrackId(url);
    return id ? { provider: "qq", id } : null;
  }

  if (APPLE_HOSTS.has(host)) {
    const id = appleMusicTrackId(url);
    return id ? { provider: "apple", id } : null;
  }

  if (KUGOU_HOSTS.has(host)) {
    const id = kugouTrackId(url);
    return id ? { provider: "kugou", id } : null;
  }

  if (KUWO_HOSTS.has(host)) {
    const id = kuwoTrackId(url);
    return id ? { provider: "kuwo", id } : null;
  }

  if (BILIBILI_HOSTS.has(host)) {
    const id = bilibiliTrackId(url);
    return id ? { provider: "bilibili", id } : null;
  }

  if (YOUTUBE_HOSTS.has(host)) {
    const id = youtubeVideoId(url);
    return id ? { provider: "youtube", id } : null;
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

function appleMusicTrackId(url: URL): string | null {
  // Album URL pointing to a specific track: /cn/album/<slug>/<albumId>?i=<trackId>
  const queryTrackId = url.searchParams.get("i");
  if (
    queryTrackId
    && APPLE_TRACK_ID.test(queryTrackId)
    && /^\/[a-z]{2}\/album\//i.test(url.pathname)
  ) {
    return queryTrackId;
  }

  // Direct song URL: /cn/song/<slug>/<trackId> or /song/<trackId>
  const songMatch = url.pathname.match(/^\/(?:[a-z]{2}\/)?song\/(?:[^/]+\/)?(\d{5,20})\/?$/i);
  if (songMatch?.[1] && APPLE_TRACK_ID.test(songMatch[1])) {
    return songMatch[1];
  }
  return null;
}

function kugouTrackId(url: URL): string | null {
  const queryHash = url.searchParams.get("hash");
  if (queryHash && KUGOU_HASH_ID.test(queryHash)) return queryHash.toUpperCase();

  const hashFragment = url.hash.replace(/^#\/?/, "");
  if (hashFragment) {
    const params = new URLSearchParams(hashFragment);
    const fragmentHash = params.get("hash");
    if (fragmentHash && KUGOU_HASH_ID.test(fragmentHash)) return fragmentHash.toUpperCase();
  }
  return null;
}

function kuwoTrackId(url: URL): string | null {
  const match = url.pathname.match(/^\/(?:play_detail|yinyue)\/(\d{1,20})(?:\.html)?\/?$/i);
  return match?.[1] && KUWO_TRACK_ID.test(match[1]) ? match[1] : null;
}

function bilibiliTrackId(url: URL): string | null {
  const videoMatch = url.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})\/?$/);
  if (videoMatch?.[1] && BILIBILI_BVID.test(videoMatch[1])) return videoMatch[1];

  const audioMatch = url.pathname.match(/^\/audio\/(au\d{1,16})\/?$/i);
  if (audioMatch?.[1] && BILIBILI_AUID.test(audioMatch[1])) return audioMatch[1].toLowerCase();
  return null;
}

function youtubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === "youtu.be") {
    const id = url.pathname.replace(/^\/+|\/+$/g, "");
    return YOUTUBE_VIDEO_ID.test(id) ? id : null;
  }

  if (url.pathname === "/watch") {
    const id = url.searchParams.get("v");
    return id && YOUTUBE_VIDEO_ID.test(id) ? id : null;
  }

  const embedOrShorts = url.pathname.match(/^\/(?:shorts|embed)\/([A-Za-z0-9_-]{11})\/?$/);
  return embedOrShorts?.[1] && YOUTUBE_VIDEO_ID.test(embedOrShorts[1]) ? embedOrShorts[1] : null;
}
