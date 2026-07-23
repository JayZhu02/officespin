import { UserVisibleError } from "./errors.js";
import type { SpotifyTrack } from "./spotify-types.js";

export interface SearchSessionContext {
  conversationId?: string;
  userId: string;
}

interface SearchSession {
  query: string;
  tracks: SpotifyTrack[];
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

export interface SearchSessionStoreOptions {
  /** Maximum number of active sessions retained in memory. */
  capacity?: number;
  /** Primarily useful for deterministic expiry and eviction tests. */
  now?: () => number;
}

const DEFAULT_CAPACITY = 1_000;

/**
 * Keeps short-lived search results isolated by conversation and requesting user.
 */
export class SearchSessionStore {
  private ttlMilliseconds: number;
  private readonly capacity: number;
  private readonly now: () => number;
  private readonly sessions = new Map<string, SearchSession>();

  constructor(ttlMinutes: number, options: SearchSessionStoreOptions = {}) {
    assertTtlMinutes(ttlMinutes);

    const capacity = options.capacity ?? DEFAULT_CAPACITY;
    if (!Number.isSafeInteger(capacity) || capacity <= 0) {
      throw new RangeError("capacity must be a positive safe integer");
    }

    this.ttlMilliseconds = ttlMinutes * 60_000;
    this.capacity = capacity;
    this.now = options.now ?? Date.now;
  }

  updateTtlMinutes(ttlMinutes: number): void {
    assertTtlMinutes(ttlMinutes);
    this.ttlMilliseconds = ttlMinutes * 60_000;
    for (const session of this.sessions.values()) {
      session.expiresAt = session.updatedAt + this.ttlMilliseconds;
    }
    this.pruneExpired(this.readNow());
  }

  save(context: SearchSessionContext, query: string, tracks: SpotifyTrack[]): void {
    const now = this.readNow();
    this.pruneExpired(now);
    const key = this.keyFor(context);
    const existing = this.sessions.get(key);

    // Delete first so a replacement is an explicit fresh write rather than an
    // update that accidentally retains the Map's original insertion order.
    this.sessions.delete(key);
    this.sessions.set(key, {
      query,
      tracks: tracks.map(cloneTrack),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt: now + this.ttlMilliseconds,
    });
    this.evictOverflow();
  }

  get(context: SearchSessionContext, index: number): SpotifyTrack {
    const now = this.readNow();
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
    this.clear(context);
  }

  clear(context: SearchSessionContext): boolean {
    const now = this.readNow();
    this.pruneExpired(now);
    return this.sessions.delete(this.keyFor(context));
  }

  cancel(context: SearchSessionContext): boolean {
    return this.clear(context);
  }

  private keyFor(context: SearchSessionContext): string {
    return JSON.stringify([context.conversationId || "direct", context.userId]);
  }

  private pruneExpired(now: number, preservedKey?: string): void {
    for (const [key, session] of this.sessions) {
      if (key !== preservedKey && session.expiresAt <= now) this.sessions.delete(key);
    }
  }

  private evictOverflow(): void {
    while (this.sessions.size > this.capacity) {
      let oldest: { key: string; session: SearchSession } | undefined;
      for (const [key, session] of this.sessions) {
        if (!oldest || compareEvictionOrder(key, session, oldest.key, oldest.session) < 0) {
          oldest = { key, session };
        }
      }
      if (!oldest) return;
      this.sessions.delete(oldest.key);
    }
  }

  private readNow(): number {
    const now = this.now();
    if (!Number.isFinite(now)) throw new RangeError("now must return a finite timestamp");
    return now;
  }
}

function assertTtlMinutes(ttlMinutes: number): void {
  if (!Number.isFinite(ttlMinutes) || ttlMinutes < 0) {
    throw new RangeError("ttlMinutes must be a non-negative finite number");
  }
}

function compareEvictionOrder(
  leftKey: string,
  left: SearchSession,
  rightKey: string,
  right: SearchSession,
): number {
  if (left.updatedAt !== right.updatedAt) return left.updatedAt - right.updatedAt;
  if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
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
    catalog_source: track.catalog_source
      ? {
          ...track.catalog_source,
          artists: [...track.catalog_source.artists],
        }
      : undefined,
  };
}
