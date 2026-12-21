import { randomUUID } from "node:crypto";

import { UserVisibleError } from "./errors.js";
import type { SpotifyTrack } from "./spotify-types.js";

export interface SearchSessionContext {
  conversationId?: string;
  userId: string;
  userName?: string;
}

export interface SearchSession {
  sessionId: string;
  query: string;
  tracks: SpotifyTrack[];
  initiatorUserId: string;
  initiatorUserName?: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

export interface SearchSessionStoreOptions {
  /** Maximum number of active sessions retained in memory. */
  capacity?: number;
  /** Primarily useful for deterministic expiry and eviction tests. */
  now?: () => number;
  /** Optional deterministic session ID generator for tests. */
  createSessionId?: () => string;
}

const DEFAULT_CAPACITY = 1_000;

interface SessionByIdEntry {
  ownerKey: string;
  session: SearchSession;
}

export interface ConsumedSessionInfo {
  trackName: string;
  pickedByName?: string;
  consumedAt: number;
}

const CONSUMED_INFO_TTL_MS = 5 * 60_000;
const CONSUMED_INFO_MAX_ENTRIES = 200;

/**
 * Keeps short-lived search results isolated by conversation and requesting user,
 * while also indexing each rendered search card by `sessionId`.
 */
export class SearchSessionStore {
  private ttlMilliseconds: number;
  private readonly capacity: number;
  private readonly now: () => number;
  private readonly createSessionId: () => string;
  private readonly sessions = new Map<string, SearchSession>();
  private readonly sessionsById = new Map<string, SessionByIdEntry>();
  private readonly consumedById = new Map<string, ConsumedSessionInfo>();

  constructor(ttlMinutes: number, options: SearchSessionStoreOptions = {}) {
    assertTtlMinutes(ttlMinutes);

    const capacity = options.capacity ?? DEFAULT_CAPACITY;
    if (!Number.isSafeInteger(capacity) || capacity <= 0) {
      throw new RangeError("capacity must be a positive safe integer");
    }

    this.ttlMilliseconds = ttlMinutes * 60_000;
    this.capacity = capacity;
    this.now = options.now ?? Date.now;
    this.createSessionId = options.createSessionId ?? (() => randomUUID().replace(/-/g, "").slice(0, 12));
  }

  updateTtlMinutes(ttlMinutes: number): void {
    assertTtlMinutes(ttlMinutes);
    this.ttlMilliseconds = ttlMinutes * 60_000;
    for (const { session } of this.sessionsById.values()) {
      session.expiresAt = session.updatedAt + this.ttlMilliseconds;
    }
    this.pruneExpired(this.readNow());
  }

  save(context: SearchSessionContext, query: string, tracks: SpotifyTrack[]): SearchSession {
    const now = this.readNow();
    this.pruneExpired(now);
    const key = this.keyFor(context);
    const existing = this.sessions.get(key);
    const session: SearchSession = {
      sessionId: this.createSessionId(),
      query,
      tracks: tracks.map(cloneTrack),
      initiatorUserId: context.userId,
      initiatorUserName: context.userName?.trim() || undefined,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt: now + this.ttlMilliseconds,
    };

    // Delete first so a replacement is an explicit fresh write rather than an
    // update that accidentally retains the Map's original insertion order.
    this.sessions.delete(key);
    this.sessions.set(key, session);
    this.sessionsById.delete(session.sessionId);
    this.sessionsById.set(session.sessionId, { ownerKey: key, session });
    this.evictOverflow();
    return cloneSession(session);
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
      this.sessionsById.delete(session.sessionId);
      this.pruneExpired(now);
      throw new UserVisibleError(
        "这次搜索结果已过期，请重新搜索后再选择。",
        "SEARCH_SESSION_EXPIRED",
      );
    }

    this.pruneExpired(now, key, session.sessionId);
    return selectTrackFromSession(session, index);
  }

  getSessionById(sessionId: string): SearchSession {
    const now = this.readNow();
    const entry = this.sessionsById.get(sessionId);

    if (!entry) {
      this.pruneExpired(now);
      throw new UserVisibleError(
        "该搜索卡片已失效或已使用，请重新搜索。",
        "SEARCH_SESSION_NOT_FOUND",
      );
    }

    if (entry.session.expiresAt <= now) {
      this.deleteBySessionEntry(sessionId, entry);
      this.pruneExpired(now);
      throw new UserVisibleError(
        "这次搜索结果已过期，请重新搜索后再选择。",
        "SEARCH_SESSION_EXPIRED",
      );
    }

    this.pruneExpired(now, entry.ownerKey, sessionId);
    return cloneSession(entry.session);
  }

  getBySessionId(
    sessionId: string,
    index: number,
  ): { session: SearchSession; track: SpotifyTrack } {
    const session = this.getSessionById(sessionId);
    const track = cloneTrack(selectTrackFromSession(session, index));
    return { session, track };
  }

  consume(context: SearchSessionContext): void {
    this.clear(context);
  }

  consumeBySessionId(
    sessionId: string,
    picked?: { trackName: string; pickedByName?: string },
  ): boolean {
    const cleared = this.clearBySessionId(sessionId);
    if (cleared && picked?.trackName) {
      const now = this.readNow();
      this.consumedById.delete(sessionId);
      this.consumedById.set(sessionId, {
        trackName: picked.trackName,
        pickedByName: picked.pickedByName?.trim() || undefined,
        consumedAt: now,
      });
      while (this.consumedById.size > CONSUMED_INFO_MAX_ENTRIES) {
        const oldest = this.consumedById.keys().next().value;
        if (oldest === undefined) break;
        this.consumedById.delete(oldest);
      }
    }
    return cleared;
  }

  getConsumedInfo(sessionId: string): ConsumedSessionInfo | undefined {
    const entry = this.consumedById.get(sessionId);
    if (!entry) return undefined;
    const now = this.readNow();
    if (now - entry.consumedAt > CONSUMED_INFO_TTL_MS) {
      this.consumedById.delete(sessionId);
      return undefined;
    }
    return { ...entry };
  }

  clear(context: SearchSessionContext): boolean {
    const now = this.readNow();
    this.pruneExpired(now);
    const key = this.keyFor(context);
    const existing = this.sessions.get(key);
    const deleted = this.sessions.delete(key);
    if (existing) this.sessionsById.delete(existing.sessionId);
    return deleted;
  }

  cancel(context: SearchSessionContext): boolean {
    return this.clear(context);
  }

  cancelBySessionId(sessionId: string): boolean {
    return this.clearBySessionId(sessionId);
  }

  private clearBySessionId(sessionId: string): boolean {
    const now = this.readNow();
    this.pruneExpired(now);
    const entry = this.sessionsById.get(sessionId);
    if (!entry) return false;
    this.deleteBySessionEntry(sessionId, entry);
    return true;
  }

  private deleteBySessionEntry(sessionId: string, entry: SessionByIdEntry): void {
    this.sessionsById.delete(sessionId);
    if (this.sessions.get(entry.ownerKey)?.sessionId === sessionId) {
      this.sessions.delete(entry.ownerKey);
    }
  }

  private keyFor(context: SearchSessionContext): string {
    return JSON.stringify([context.conversationId || "direct", context.userId]);
  }

  private pruneExpired(
    now: number,
    preservedKey?: string,
    preservedSessionId?: string,
  ): void {
    for (const [key, session] of this.sessions) {
      if (key !== preservedKey && session.expiresAt <= now) {
        this.sessions.delete(key);
      }
    }
    for (const [sessionId, entry] of this.sessionsById) {
      if (sessionId !== preservedSessionId && entry.session.expiresAt <= now) {
        this.sessionsById.delete(sessionId);
      }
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
      if (!oldest) break;
      this.sessions.delete(oldest.key);
      this.sessionsById.delete(oldest.session.sessionId);
    }
    while (this.sessionsById.size > this.capacity) {
      let oldest: { sessionId: string; entry: SessionByIdEntry } | undefined;
      for (const [sessionId, entry] of this.sessionsById) {
        if (
          !oldest
          || compareEvictionOrder(sessionId, entry.session, oldest.sessionId, oldest.entry.session) < 0
        ) {
          oldest = { sessionId, entry };
        }
      }
      if (!oldest) break;
      this.deleteBySessionEntry(oldest.sessionId, oldest.entry);
    }
  }

  private readNow(): number {
    const now = this.now();
    if (!Number.isFinite(now)) throw new RangeError("now must return a finite timestamp");
    return now;
  }
}

function selectTrackFromSession(session: SearchSession, index: number): SpotifyTrack {
  if (!Number.isInteger(index) || index < 1 || index > session.tracks.length) {
    throw new UserVisibleError(
      `请输入 1 到 ${session.tracks.length} 之间的搜索结果序号。`,
      "SEARCH_RESULT_OUT_OF_RANGE",
    );
  }
  // The range check above guarantees this entry exists under noUncheckedIndexedAccess.
  return session.tracks[index - 1]!;
}

function cloneSession(session: SearchSession): SearchSession {
  return {
    ...session,
    tracks: session.tracks.map(cloneTrack),
  };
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
