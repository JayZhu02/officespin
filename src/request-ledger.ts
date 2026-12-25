import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

import type { AppConfig } from "./config.js";
import type { LeaderboardPeriod, StorageHealthView } from "./control-api.js";
import { UserVisibleError } from "./errors.js";
import type { SpotifyTrack } from "./spotify-types.js";

export type { LeaderboardPeriod };

type RequestPolicy = Pick<AppConfig["policy"], "duplicateWindowMinutes">;

const MINIMUM_QUEUE_ATTRIBUTION_MINUTES = 60;
const MINIMUM_HISTORY_RETENTION_MINUTES = 24 * 60;
const PERSISTENT_EVENT_RETENTION_MS = 365 * 24 * 60 * 60_000;
const MAX_PERSISTENT_EVENTS = 20_000;

interface RequestRecord {
  userId: string;
  userName: string;
  trackUri: string;
  trackName: string;
  artists: string;
  requestedAt: number;
  conversationId?: string;
}

interface LedgerFile {
  version: 1;
  requests: RequestRecord[];
}

interface PersistentLeaderboardEvent {
  trackUri: string;
  trackName: string;
  artists: string;
  requestedByName: string;
  requestedAt: number;
}

interface ArchivedRequesterEntry {
  requestedByName: string;
  count: number;
  lastRequestedAt: number;
}

interface PersistentLeaderboardFile {
  version: 1;
  startedAt: number | null;
  archivedTotalRequests: number;
  archivedTracks: Record<string, LeaderboardTrackEntry>;
  archivedRequesters: Record<string, ArchivedRequesterEntry>;
  events: PersistentLeaderboardEvent[];
}

export interface RecentRequest {
  trackUri: string;
  trackName: string;
  artists: string;
  requestedAt: number;
}

export interface RequestHistoryEntry extends RecentRequest {
  requestedByName: string | null;
}

export interface LeaderboardTrackEntry {
  trackUri: string;
  trackName: string;
  artists: string;
  count: number;
  lastRequestedAt: number;
}

export interface LeaderboardRequesterEntry {
  requestedByName: string;
  count: number;
}

export interface RequestLeaderboard {
  period: LeaderboardPeriod;
  sinceAt: number | null;
  totalRequests: number;
  topTracks: LeaderboardTrackEntry[];
  topRequesters: LeaderboardRequesterEntry[];
}

export interface DailyRequestSummary {
  totalRequests: number;
  topTracks: LeaderboardTrackEntry[];
  topRequesters: LeaderboardRequesterEntry[];
  conversationIds: string[];
}

export interface UserRequestSummary {
  recentRequests: RecentRequest[];
}

export interface QueueRequestAttribution {
  requestedByName: string;
  requestedByUserId?: string;
  requestedAt: number;
  conversationId?: string;
}

export interface UserQueueRequestMatch {
  position: number;
  trackUri: string;
  requestedAt: number;
}

export interface RequestRecordResult {
  persisted: boolean;
}

export interface RequestLedgerLogEvent {
  timestamp: string;
  eventCode:
    | "LEDGER_PERSIST_FAILURE"
    | "LEDGER_PERSIST_FAILURE_SUMMARY"
    | "LEDGER_PERSIST_RECOVERED";
  errorCode?: string;
  failuresSinceLastReport?: number;
  totalFailures?: number;
  outageDurationMs?: number;
}

export interface RequestLedgerLogger {
  error(event: RequestLedgerLogEvent): void;
  info?(event: RequestLedgerLogEvent): void;
}

export interface RequestLedgerOptions {
  logger?: RequestLedgerLogger;
}

export class RequestLedger {
  private readonly filePath: string;
  private readonly historyFilePath: string;
  private readonly logger: RequestLedgerLogger;
  private requests: RequestRecord[] = [];
  private leaderboardHistory: PersistentLeaderboardFile = createEmptyLeaderboardHistory();
  private storageHealth: StorageHealthView = {
    status: "ok",
    lastSuccessfulAt: null,
    lastFailureAt: null,
    consecutiveFailures: 0,
  };
  private persistenceFailureSeries?: {
    startedAt: number;
    lastLoggedAt: number;
    total: number;
    pending: number;
  };

  constructor(
    dataDir: string,
    private readonly policy: RequestPolicy,
    options: RequestLedgerOptions = {},
  ) {
    this.filePath = path.join(dataDir, "request-ledger.json");
    this.historyFilePath = path.join(dataDir, "leaderboard-history.json");
    this.logger = options.logger ?? defaultLedgerLogger;
  }

  async initialize(): Promise<void> {
    let loadedRequests: RequestRecord[] = [];
    try {
      const raw = await readFile(this.filePath, "utf8");
      const value: unknown = JSON.parse(raw);
      if (!isLedgerFile(value)) throw new Error("点歌记录结构不正确");
      loadedRequests = value.requests;
    } catch (error) {
      if (!(isNodeError(error) && error.code === "ENOENT")) {
        throw new Error(`无法读取点歌记录：${String(error)}`, { cause: error });
      }
    }

    let seededHistory = false;
    try {
      const rawHistory = await readFile(this.historyFilePath, "utf8");
      const parsedHistory: unknown = JSON.parse(rawHistory);
      if (!isPersistentLeaderboardFile(parsedHistory)) {
        throw new Error("持续点歌榜数据格式不正确");
      }
      this.leaderboardHistory = parsedHistory;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        this.leaderboardHistory = createEmptyLeaderboardHistory();
        for (const record of loadedRequests) {
          this.appendLeaderboardEvent(toPersistentEvent(record));
        }
        seededHistory = loadedRequests.length > 0;
      } else {
        throw new Error(`无法读取持续点歌榜记录：${String(error)}`, { cause: error });
      }
    }

    const now = Date.now();
    this.requests = loadedRequests;
    this.prune(now);
    this.rollPersistentEvents(now);
    if (seededHistory) {
      await this.saveLeaderboardHistory();
    }
    this.markStorageSuccess(now);
  }

  getStorageHealth(): StorageHealthView {
    return { ...this.storageHealth };
  }

  assertTrackNotDuplicate(track: SpotifyTrack, now = Date.now()): void {
    if (this.policy.duplicateWindowMinutes === 0) return;
    const cutoff = now - this.policy.duplicateWindowMinutes * 60_000;
    const duplicate = this.requests.find(
      (record) => record.trackUri === track.uri && record.requestedAt > cutoff,
    );
    if (!duplicate) return;
    const requestedByName = displayNameFor(duplicate);

    throw new UserVisibleError(
      requestedByName
        ? `“${track.name}”最近已经由 ${requestedByName} 点过了，先换一首吧。`
        : `“${track.name}”最近已经点过了，先换一首吧。`,
      "DUPLICATE_TRACK",
    );
  }

  /**
   * Returns a point-in-time view without changing the v1 ledger on disk.
   */
  getUserSummary(userId: string, now = Date.now()): UserRequestSummary {
    const retainedRequests = this.requests.filter(
      (record) => record.requestedAt > this.retentionCutoff(now),
    );
    const recentRequests = retainedRequests
      .filter((record) => record.userId === userId)
      .sort((left, right) => right.requestedAt - left.requestedAt)
      .slice(0, 3)
      .map(toRecentRequest);

    return { recentRequests };
  }

  /**
   * Returns recent requests across all users within the retention window, newest first,
   * without exposing raw platform user IDs.
   */
  getRecentHistory(limit = 20, now = Date.now()): RequestHistoryEntry[] {
    const safeLimit = Number.isFinite(limit)
      ? Math.max(1, Math.min(100, Math.trunc(limit)))
      : 20;
    const cutoff = this.retentionCutoff(now);
    return this.requests
      .filter((record) => record.requestedAt > cutoff)
      .sort((left, right) => right.requestedAt - left.requestedAt)
      .slice(0, safeLimit)
      .map((record) => ({
        trackUri: record.trackUri,
        trackName: record.trackName,
        artists: record.artists,
        requestedByName: displayNameFor(record) ?? null,
        requestedAt: record.requestedAt,
      }));
  }

  /**
   * Aggregates persistent requests into top tracks and top requesters without exposing user IDs.
   * Defaults to `"all"` (continuous all-time cumulative leaderboard).
   */
  getLeaderboard(
    limit = 5,
    now = Date.now(),
    period: LeaderboardPeriod = "all",
  ): RequestLeaderboard {
    const safeLimit = Number.isFinite(limit)
      ? Math.max(1, Math.min(20, Math.trunc(limit)))
      : 5;

    const trackMap = new Map<string, LeaderboardTrackEntry>();
    const requesterMap = new Map<string, ArchivedRequesterEntry>();
    let totalRequests = 0;
    let sinceAt: number | null = null;
    let filteredEvents: readonly PersistentLeaderboardEvent[];

    if (period === "all") {
      totalRequests = this.leaderboardHistory.archivedTotalRequests;
      sinceAt = this.leaderboardHistory.startedAt;
      for (const entry of Object.values(this.leaderboardHistory.archivedTracks)) {
        trackMap.set(entry.trackUri, { ...entry });
      }
      for (const entry of Object.values(this.leaderboardHistory.archivedRequesters)) {
        requesterMap.set(entry.requestedByName, { ...entry });
      }
      filteredEvents = this.leaderboardHistory.events;
    } else if (period === "today") {
      const midnight = new Date(now);
      midnight.setHours(0, 0, 0, 0);
      const startOfDayMs = midnight.getTime();
      sinceAt = startOfDayMs;
      filteredEvents = this.leaderboardHistory.events.filter(
        (event) => event.requestedAt >= startOfDayMs && event.requestedAt <= now,
      );
    } else {
      const days = period === "7d" ? 7 : 30;
      const cutoff = now - days * 24 * 60 * 60_000;
      sinceAt = cutoff;
      filteredEvents = this.leaderboardHistory.events.filter(
        (event) => event.requestedAt > cutoff && event.requestedAt <= now,
      );
    }

    for (const event of filteredEvents) {
      totalRequests += 1;
      accumulateTrack(trackMap, event);
      accumulateRequester(requesterMap, event);
    }

    const topTracks = [...trackMap.values()]
      .sort((a, b) => (b.count - a.count) || (b.lastRequestedAt - a.lastRequestedAt))
      .slice(0, safeLimit);
    const topRequesters = [...requesterMap.values()]
      .sort((a, b) => (b.count - a.count) || (b.lastRequestedAt - a.lastRequestedAt))
      .slice(0, safeLimit)
      .map(({ requestedByName, count }) => ({ requestedByName, count }));

    return {
      period,
      sinceAt,
      totalRequests,
      topTracks,
      topRequesters,
    };
  }

  /**
   * Aggregates today's requests (since local midnight of `now`) along with active
   * conversation IDs for end-of-day office summary cards.
   */
  getDailySummary(limit = 3, now = Date.now()): DailyRequestSummary {
    const safeLimit = Number.isFinite(limit)
      ? Math.max(1, Math.min(20, Math.trunc(limit)))
      : 3;
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const startOfDayMs = midnight.getTime();
    const todayRecords = this.requests.filter(
      (record) => record.requestedAt >= startOfDayMs && record.requestedAt <= now,
    );

    const trackMap = new Map<string, LeaderboardTrackEntry>();
    const requesterMap = new Map<string, { requestedByName: string; count: number; lastRequestedAt: number }>();
    const conversationSet = new Set<string>();

    for (const record of todayRecords) {
      if (record.conversationId) conversationSet.add(record.conversationId);
      const existingTrack = trackMap.get(record.trackUri);
      if (existingTrack) {
        existingTrack.count += 1;
        if (record.requestedAt >= existingTrack.lastRequestedAt) {
          existingTrack.lastRequestedAt = record.requestedAt;
          existingTrack.trackName = record.trackName;
          existingTrack.artists = record.artists;
        }
      } else {
        trackMap.set(record.trackUri, {
          trackUri: record.trackUri,
          trackName: record.trackName,
          artists: record.artists,
          count: 1,
          lastRequestedAt: record.requestedAt,
        });
      }

      const name = displayNameFor(record);
      if (name) {
        const existingRequester = requesterMap.get(name);
        if (existingRequester) {
          existingRequester.count += 1;
          if (record.requestedAt > existingRequester.lastRequestedAt) {
            existingRequester.lastRequestedAt = record.requestedAt;
          }
        } else {
          requesterMap.set(name, {
            requestedByName: name,
            count: 1,
            lastRequestedAt: record.requestedAt,
          });
        }
      }
    }

    const topTracks = [...trackMap.values()]
      .sort((a, b) => (b.count - a.count) || (b.lastRequestedAt - a.lastRequestedAt))
      .slice(0, safeLimit);
    const topRequesters = [...requesterMap.values()]
      .sort((a, b) => (b.count - a.count) || (b.lastRequestedAt - a.lastRequestedAt))
      .slice(0, safeLimit)
      .map(({ requestedByName, count }) => ({ requestedByName, count }));

    return {
      totalRequests: todayRecords.length,
      topTracks,
      topRequesters,
      conversationIds: [...conversationSet],
    };
  }

  /**
   * Conservatively attributes queued URIs to requesters. A match is returned only
   * when both the queue and the retained ledger contain that URI exactly once.
   */
  matchQueueRequests(
    queueItems: readonly { uri?: string }[],
    now = Date.now(),
  ): Array<QueueRequestAttribution | null> {
    return this.matchQueueRequestRecords(queueItems, now).map((record) => {
      if (!record) return null;
      const requestedByName = displayNameFor(record);
      if (!requestedByName) return null;
      return { requestedByName, requestedAt: record.requestedAt };
    });
  }

  findUserQueueRequests(
    userId: string,
    queueItems: readonly { uri?: string }[],
    now = Date.now(),
  ): UserQueueRequestMatch[] {
    const records = this.matchQueueRequestRecords(queueItems, now);
    const matches: UserQueueRequestMatch[] = [];
    records.forEach((record, index) => {
      const uri = queueItems[index]?.uri;
      if (!record || record.userId !== userId || !uri) return;
      matches.push({ position: index + 1, trackUri: uri, requestedAt: record.requestedAt });
    });
    return matches;
  }

  async record(
    userId: string,
    userName: string,
    track: SpotifyTrack,
    now = Date.now(),
    conversationId?: string,
  ): Promise<RequestRecordResult> {
    const normalizedName = userName.trim();
    const normalizedConversation = conversationId?.trim();
    const entry: RequestRecord = {
      userId,
      userName: normalizedName && normalizedName !== userId ? normalizedName : "",
      trackUri: track.uri,
      trackName: track.name,
      artists: track.artists.map((artist) => artist.name).join("、"),
      requestedAt: now,
    };
    if (normalizedConversation) {
      entry.conversationId = normalizedConversation;
    }
    this.requests.push(entry);
    this.appendLeaderboardEvent(toPersistentEvent(entry));
    this.prune(now);
    this.rollPersistentEvents(now);
    try {
      await this.save();
      this.logPersistenceRecovery(now);
      this.markStorageSuccess(now);
      return { persisted: true };
    } catch (error) {
      this.markStorageFailure(now);
      this.logPersistenceFailure(error, now);
      return { persisted: false };
    }
  }

  private matchQueueRequestRecords(
    queueItems: readonly { uri?: string }[],
    now: number,
  ): Array<RequestRecord | null> {
    const cutoff = now - Math.max(
      MINIMUM_QUEUE_ATTRIBUTION_MINUTES,
      this.policy.duplicateWindowMinutes,
    ) * 60_000;
    const retained = this.requests.filter((record) => record.requestedAt > cutoff);
    const queueCounts = countByUri(queueItems);
    const recordsByUri = new Map<string, RequestRecord[]>();

    for (const record of retained) {
      const records = recordsByUri.get(record.trackUri) ?? [];
      records.push(record);
      recordsByUri.set(record.trackUri, records);
    }

    return queueItems.map((item) => {
      const uri = item.uri;
      if (!uri || queueCounts.get(uri) !== 1) return null;
      const records = recordsByUri.get(uri);
      const record = records?.length === 1 ? records[0] : undefined;
      return record ?? null;
    });
  }

  /**
   * Finds the most recent requester attribution for a single track (e.g., currently playing)
   * within the active queue attribution window.
   */
  matchTrackRequest(
    item: { uri?: string } | null | undefined,
    now = Date.now(),
  ): QueueRequestAttribution | null {
    const detailed = this.matchTrackRequestWithUser(item, now);
    if (!detailed) return null;
    return detailed.conversationId
      ? {
          requestedByName: detailed.requestedByName,
          requestedAt: detailed.requestedAt,
          conversationId: detailed.conversationId,
        }
      : {
          requestedByName: detailed.requestedByName,
          requestedAt: detailed.requestedAt,
        };
  }

  /**
   * Like `matchTrackRequest`, but also includes the requester's platform user ID
   * (for Feishu `<at id="...">` now-playing mentions).
   */
  matchTrackRequestWithUser(
    item: { uri?: string } | null | undefined,
    now = Date.now(),
  ): QueueRequestAttribution | null {
    const uri = item?.uri?.trim();
    if (!uri) return null;
    const cutoff = now - Math.max(
      MINIMUM_QUEUE_ATTRIBUTION_MINUTES,
      this.policy.duplicateWindowMinutes,
    ) * 60_000;

    let latest: RequestRecord | undefined;
    for (const record of this.requests) {
      if (record.requestedAt <= cutoff || record.trackUri !== uri) continue;
      if (!latest || record.requestedAt >= latest.requestedAt) {
        latest = record;
      }
    }
    if (!latest) return null;
    const requestedByName = displayNameFor(latest);
    if (!requestedByName) return null;
    const attribution: QueueRequestAttribution = {
      requestedByName,
      requestedAt: latest.requestedAt,
    };
    if (latest.userId) {
      attribution.requestedByUserId = latest.userId;
    }
    if (latest.conversationId) {
      attribution.conversationId = latest.conversationId;
    }
    return attribution;
  }

  private prune(now: number): void {
    const cutoff = this.retentionCutoff(now);
    this.requests = this.requests.filter((record) => record.requestedAt > cutoff);
  }

  private retentionCutoff(now: number): number {
    const longestWindowMinutes = Math.max(
      this.policy.duplicateWindowMinutes,
      MINIMUM_HISTORY_RETENTION_MINUTES,
    );
    return now - longestWindowMinutes * 60_000;
  }

  private appendLeaderboardEvent(event: PersistentLeaderboardEvent): void {
    if (
      this.leaderboardHistory.startedAt === null
      || event.requestedAt < this.leaderboardHistory.startedAt
    ) {
      this.leaderboardHistory.startedAt = event.requestedAt;
    }
    this.leaderboardHistory.events.push(event);
  }

  private rollPersistentEvents(now: number): void {
    const events = this.leaderboardHistory.events;
    if (events.length === 0) return;
    const cutoff = now - PERSISTENT_EVENT_RETENTION_MS;
    const needsAgeRoll = events.some((event) => event.requestedAt < cutoff);
    const needsCapRoll = events.length > MAX_PERSISTENT_EVENTS;
    if (!needsAgeRoll && !needsCapRoll) return;

    const sorted = [...events].sort((a, b) => a.requestedAt - b.requestedAt);
    const kept: PersistentLeaderboardEvent[] = [];
    const overflowCount = Math.max(0, sorted.length - MAX_PERSISTENT_EVENTS);

    for (let index = 0; index < sorted.length; index += 1) {
      const event = sorted[index]!;
      if (index < overflowCount || event.requestedAt < cutoff) {
        this.archivePersistentEvent(event);
      } else {
        kept.push(event);
      }
    }
    this.leaderboardHistory.events = kept;
  }

  private archivePersistentEvent(event: PersistentLeaderboardEvent): void {
    this.leaderboardHistory.archivedTotalRequests += 1;
    const existingTrack = this.leaderboardHistory.archivedTracks[event.trackUri];
    if (existingTrack) {
      existingTrack.count += 1;
      if (event.requestedAt >= existingTrack.lastRequestedAt) {
        existingTrack.lastRequestedAt = event.requestedAt;
        existingTrack.trackName = event.trackName;
        existingTrack.artists = event.artists;
      }
    } else {
      this.leaderboardHistory.archivedTracks[event.trackUri] = {
        trackUri: event.trackUri,
        trackName: event.trackName,
        artists: event.artists,
        count: 1,
        lastRequestedAt: event.requestedAt,
      };
    }

    const name = event.requestedByName.trim();
    if (name) {
      const existingRequester = this.leaderboardHistory.archivedRequesters[name];
      if (existingRequester) {
        existingRequester.count += 1;
        if (event.requestedAt > existingRequester.lastRequestedAt) {
          existingRequester.lastRequestedAt = event.requestedAt;
        }
      } else {
        this.leaderboardHistory.archivedRequesters[name] = {
          requestedByName: name,
          count: 1,
          lastRequestedAt: event.requestedAt,
        };
      }
    }
  }

  private async save(): Promise<void> {
    const directory = path.dirname(this.filePath);
    await mkdir(directory, { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    const value: LedgerFile = { version: 1, requests: this.requests };
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temporaryPath, this.filePath);
    await this.saveLeaderboardHistory();
  }

  private async saveLeaderboardHistory(): Promise<void> {
    const directory = path.dirname(this.historyFilePath);
    await mkdir(directory, { recursive: true });
    const temporaryPath = `${this.historyFilePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(this.leaderboardHistory, null, 2)}\n`, "utf8");
    await rename(temporaryPath, this.historyFilePath);
  }

  private logPersistenceFailure(error: unknown, now: number): void {
    const series = this.persistenceFailureSeries;
    if (series) {
      series.total += 1;
      series.pending += 1;
      if (now - series.lastLoggedAt < 60_000) return;
      try {
        this.logger.error({
          timestamp: new Date(now).toISOString(),
          eventCode: "LEDGER_PERSIST_FAILURE_SUMMARY",
          failuresSinceLastReport: series.pending,
          totalFailures: series.total,
          outageDurationMs: Math.max(0, now - series.startedAt),
        });
      } catch {
        // Persistence reporting must not turn an already queued song into a failure.
      }
      series.pending = 0;
      series.lastLoggedAt = now;
      return;
    }

    this.persistenceFailureSeries = {
      startedAt: now,
      lastLoggedAt: now,
      total: 1,
      pending: 0,
    };
    try {
      this.logger.error({
        timestamp: new Date(now).toISOString(),
        eventCode: "LEDGER_PERSIST_FAILURE",
        errorCode: errorCodeFor(error),
      });
    } catch {
      // Persistence reporting must not turn an already queued song into a failure.
    }
  }

  private logPersistenceRecovery(now: number): void {
    const series = this.persistenceFailureSeries;
    if (!series) return;
    try {
      this.logger.info?.({
        timestamp: new Date(now).toISOString(),
        eventCode: "LEDGER_PERSIST_RECOVERED",
        totalFailures: series.total,
        outageDurationMs: Math.max(0, now - series.startedAt),
      });
    } catch {
      // Storage recovery remains successful even when telemetry cannot be written.
    }
    this.persistenceFailureSeries = undefined;
  }

  private markStorageSuccess(now: number): void {
    this.storageHealth = {
      status: "ok",
      lastSuccessfulAt: new Date(now).toISOString(),
      lastFailureAt: this.storageHealth.lastFailureAt,
      consecutiveFailures: 0,
    };
  }

  private markStorageFailure(now: number): void {
    this.storageHealth = {
      ...this.storageHealth,
      status: "degraded",
      lastFailureAt: new Date(now).toISOString(),
      consecutiveFailures: this.storageHealth.consecutiveFailures + 1,
    };
  }
}

const defaultLedgerLogger: RequestLedgerLogger = {
  error(event) {
    console.error(JSON.stringify(event));
  },
};

function displayNameFor(record: RequestRecord): string | undefined {
  const normalized = record.userName.trim();
  return normalized && normalized !== record.userId ? normalized : undefined;
}

function errorCodeFor(error: unknown): string {
  if (isNodeError(error) && typeof error.code === "string") return error.code;
  return error instanceof Error && error.name ? error.name : "UNKNOWN";
}

function toRecentRequest(record: RequestRecord): RecentRequest {
  return {
    trackUri: record.trackUri,
    trackName: record.trackName,
    artists: record.artists,
    requestedAt: record.requestedAt,
  };
}

function countByUri(items: readonly { uri?: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.uri) continue;
    counts.set(item.uri, (counts.get(item.uri) ?? 0) + 1);
  }
  return counts;
}

function createEmptyLeaderboardHistory(): PersistentLeaderboardFile {
  return {
    version: 1,
    startedAt: null,
    archivedTotalRequests: 0,
    archivedTracks: {},
    archivedRequesters: {},
    events: [],
  };
}

function toPersistentEvent(record: RequestRecord): PersistentLeaderboardEvent {
  return {
    trackUri: record.trackUri,
    trackName: record.trackName,
    artists: record.artists,
    requestedByName: displayNameFor(record) ?? "",
    requestedAt: record.requestedAt,
  };
}

function accumulateTrack(
  trackMap: Map<string, LeaderboardTrackEntry>,
  event: PersistentLeaderboardEvent,
): void {
  const existing = trackMap.get(event.trackUri);
  if (existing) {
    existing.count += 1;
    if (event.requestedAt >= existing.lastRequestedAt) {
      existing.lastRequestedAt = event.requestedAt;
      existing.trackName = event.trackName;
      existing.artists = event.artists;
    }
    return;
  }
  trackMap.set(event.trackUri, {
    trackUri: event.trackUri,
    trackName: event.trackName,
    artists: event.artists,
    count: 1,
    lastRequestedAt: event.requestedAt,
  });
}

function accumulateRequester(
  requesterMap: Map<string, ArchivedRequesterEntry>,
  event: PersistentLeaderboardEvent,
): void {
  const name = event.requestedByName.trim();
  if (!name) return;
  const existing = requesterMap.get(name);
  if (existing) {
    existing.count += 1;
    if (event.requestedAt > existing.lastRequestedAt) {
      existing.lastRequestedAt = event.requestedAt;
    }
    return;
  }
  requesterMap.set(name, {
    requestedByName: name,
    count: 1,
    lastRequestedAt: event.requestedAt,
  });
}

function isPersistentLeaderboardFile(value: unknown): value is PersistentLeaderboardFile {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (
    record.version !== 1
    || (record.startedAt !== null && typeof record.startedAt !== "number")
    || typeof record.archivedTotalRequests !== "number"
    || !record.archivedTracks
    || typeof record.archivedTracks !== "object"
    || Array.isArray(record.archivedTracks)
    || !record.archivedRequesters
    || typeof record.archivedRequesters !== "object"
    || Array.isArray(record.archivedRequesters)
    || !Array.isArray(record.events)
  ) {
    return false;
  }
  const tracksValid = Object.values(record.archivedTracks as Record<string, unknown>)
    .every(isArchivedTrackEntry);
  const requestersValid = Object.values(record.archivedRequesters as Record<string, unknown>)
    .every(isArchivedRequesterEntry);
  const eventsValid = record.events.every(isPersistentLeaderboardEvent);
  return tracksValid && requestersValid && eventsValid;
}

function isArchivedTrackEntry(value: unknown): value is LeaderboardTrackEntry {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.trackUri === "string"
    && typeof record.trackName === "string"
    && typeof record.artists === "string"
    && typeof record.count === "number"
    && typeof record.lastRequestedAt === "number"
  );
}

function isArchivedRequesterEntry(value: unknown): value is ArchivedRequesterEntry {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.requestedByName === "string"
    && typeof record.count === "number"
    && typeof record.lastRequestedAt === "number"
  );
}

function isPersistentLeaderboardEvent(value: unknown): value is PersistentLeaderboardEvent {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.trackUri === "string"
    && typeof record.trackName === "string"
    && typeof record.artists === "string"
    && typeof record.requestedByName === "string"
    && typeof record.requestedAt === "number"
  );
}

function isLedgerFile(value: unknown): value is LedgerFile {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.version === 1 && Array.isArray(record.requests) && record.requests.every(isRequestRecord);
}

function isRequestRecord(value: unknown): value is RequestRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.userId === "string" &&
    typeof record.userName === "string" &&
    typeof record.trackUri === "string" &&
    typeof record.trackName === "string" &&
    typeof record.artists === "string" &&
    typeof record.requestedAt === "number" &&
    (record.conversationId === undefined || typeof record.conversationId === "string")
  );
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
