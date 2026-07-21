import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

import type { AppConfig } from "./config.js";
import type { StorageHealthView } from "./control-api.js";
import { UserVisibleError } from "./errors.js";
import type { SpotifyTrack } from "./spotify-types.js";

type RequestPolicy = Pick<
  AppConfig["policy"],
  "maxRequestsPerUser" | "requestWindowMinutes" | "duplicateWindowMinutes"
>;

interface RequestRecord {
  userId: string;
  userName: string;
  trackUri: string;
  trackName: string;
  artists: string;
  requestedAt: number;
}

interface LedgerFile {
  version: 1;
  requests: RequestRecord[];
}

export interface RecentRequest {
  trackUri: string;
  trackName: string;
  artists: string;
  requestedAt: number;
}

export interface UserRequestSummary {
  used: number;
  remaining: number;
  resetAt: number | null;
  recentRequests: RecentRequest[];
}

export interface QueueRequestAttribution {
  requestedByName: string;
  requestedAt: number;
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
  private readonly logger: RequestLedgerLogger;
  private requests: RequestRecord[] = [];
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
    this.logger = options.logger ?? defaultLedgerLogger;
  }

  async initialize(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const value: unknown = JSON.parse(raw);
      if (!isLedgerFile(value)) throw new Error("点歌记录结构不正确");
      this.requests = value.requests;
      this.prune(Date.now());
      this.markStorageSuccess(Date.now());
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        this.markStorageSuccess(Date.now());
        return;
      }
      throw new Error(`无法读取点歌记录：${String(error)}`, { cause: error });
    }
  }

  getStorageHealth(): StorageHealthView {
    return { ...this.storageHealth };
  }

  assertUserCanRequest(userId: string, now = Date.now()): void {
    this.prune(now);
    const windowMs = this.policy.requestWindowMinutes * 60_000;
    const recent = this.requests
      .filter((record) => record.userId === userId && record.requestedAt > now - windowMs)
      .sort((a, b) => a.requestedAt - b.requestedAt);

    if (recent.length < this.policy.maxRequestsPerUser) return;
    const oldest = recent[0];
    const waitMinutes = oldest ? Math.max(1, Math.ceil((oldest.requestedAt + windowMs - now) / 60_000)) : 1;
    throw new UserVisibleError(
      `你在最近 ${this.policy.requestWindowMinutes} 分钟已点了 ${this.policy.maxRequestsPerUser} 首，请约 ${waitMinutes} 分钟后再点，让大家都能听到想听的歌。`,
      "USER_REQUEST_LIMIT",
    );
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
   * resetAt is the next time one of the requests in the active quota window expires.
   */
  getUserSummary(userId: string, now = Date.now()): UserRequestSummary {
    const windowMs = this.policy.requestWindowMinutes * 60_000;
    const retainedRequests = this.requests.filter(
      (record) => record.requestedAt > this.retentionCutoff(now),
    );
    const activeRequests = retainedRequests
      .filter((record) => record.userId === userId && record.requestedAt > now - windowMs)
      .sort((left, right) => left.requestedAt - right.requestedAt);
    const recentRequests = retainedRequests
      .filter((record) => record.userId === userId)
      .sort((left, right) => right.requestedAt - left.requestedAt)
      .slice(0, 3)
      .map(toRecentRequest);

    return {
      used: activeRequests.length,
      remaining: Math.max(this.policy.maxRequestsPerUser - activeRequests.length, 0),
      resetAt: activeRequests[0]
        ? activeRequests[0].requestedAt + windowMs
        : null,
      recentRequests,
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
  ): Promise<RequestRecordResult> {
    const normalizedName = userName.trim();
    this.requests.push({
      userId,
      userName: normalizedName && normalizedName !== userId ? normalizedName : "",
      trackUri: track.uri,
      trackName: track.name,
      artists: track.artists.map((artist) => artist.name).join("、"),
      requestedAt: now,
    });
    this.prune(now);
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
      this.policy.requestWindowMinutes,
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

  private prune(now: number): void {
    const cutoff = this.retentionCutoff(now);
    this.requests = this.requests.filter((record) => record.requestedAt > cutoff);
  }

  private retentionCutoff(now: number): number {
    const longestWindowMinutes = Math.max(
      this.policy.requestWindowMinutes,
      this.policy.duplicateWindowMinutes,
      24 * 60,
    );
    return now - longestWindowMinutes * 60_000;
  }

  private async save(): Promise<void> {
    const directory = path.dirname(this.filePath);
    await mkdir(directory, { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    const value: LedgerFile = { version: 1, requests: this.requests };
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temporaryPath, this.filePath);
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
    typeof record.requestedAt === "number"
  );
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
