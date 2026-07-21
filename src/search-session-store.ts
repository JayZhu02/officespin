import { UserVisibleError } from "./errors.js";
import type { SpotifyTrack } from "./spotify-types.js";

export interface SearchSessionContext {
  conversationId?: string;
  userId: string;
}

interface SearchSession {
  query: string;
  tracks: SpotifyTrack[];
  expiresAt: number;
}

/**
 * Keeps short-lived search results isolated by conversation and requesting user.
 */
export class SearchSessionStore {
  private readonly ttlMilliseconds: number;
  private readonly sessions = new Map<string, SearchSession>();

  constructor(ttlMinutes: number) {
    if (!Number.isFinite(ttlMinutes) || ttlMinutes < 0) {
      throw new RangeError("ttlMinutes must be a non-negative finite number");
    }

    this.ttlMilliseconds = ttlMinutes * 60_000;
  }

  save(context: SearchSessionContext, query: string, tracks: SpotifyTrack[]): void {
    const now = Date.now();
    this.pruneExpired(now);
    this.sessions.set(this.keyFor(context), {
      query,
      tracks: tracks.map(cloneTrack),
      expiresAt: now + this.ttlMilliseconds,
    });
  }

  get(context: SearchSessionContext, index: number): SpotifyTrack {
    const now = Date.now();
    const key = this.keyFor(context);
    const session = this.sessions.get(key);

    if (!session) {
      this.pruneExpired(now);
      throw new UserVisibleError(
        "没有找到你的搜索结果，请先发送“搜索 + 歌曲名称”。",
        "SEARCH_SESSION_NOT_FOUND",
      );
    }

    if (session.expiresAt <= now) {
      this.sessions.delete(key);
      this.pruneExpired(now);
      throw new UserVisibleError(
        "这次搜索结果已过期，请重新搜索后再选择。",
        "SEARCH_SESSION_EXPIRED",
      );
    }

    this.pruneExpired(now, key);
    if (!Number.isInteger(index) || index < 1 || index > session.tracks.length) {
      throw new UserVisibleError(
        `请输入 1 到 ${session.tracks.length} 之间的搜索结果序号。`,
        "SEARCH_RESULT_OUT_OF_RANGE",
      );
    }

    // The range check above guarantees this entry exists under noUncheckedIndexedAccess.
    return session.tracks[index - 1]!;
  }

  consume(context: SearchSessionContext): void {
    const now = Date.now();
    this.sessions.delete(this.keyFor(context));
    this.pruneExpired(now);
  }

  private keyFor(context: SearchSessionContext): string {
    return JSON.stringify([context.conversationId || "direct", context.userId]);
  }

  private pruneExpired(now: number, preservedKey?: string): void {
    for (const [key, session] of this.sessions) {
      if (key !== preservedKey && session.expiresAt <= now) this.sessions.delete(key);
    }
  }
}

function cloneTrack(track: SpotifyTrack): SpotifyTrack {
  return {
    ...track,
    artists: track.artists.map((artist) => ({ ...artist })),
    album: track.album
      ? {
          ...track.album,
          images: track.album.images?.map((image) => ({ ...image })),
        }
      : undefined,
    external_urls: track.external_urls ? { ...track.external_urls } : undefined,
  };
}
