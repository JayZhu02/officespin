import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

import type { AppConfig } from "./config.js";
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

export class RequestLedger {
  private readonly filePath: string;
  private requests: RequestRecord[] = [];

  constructor(
    dataDir: string,
    private readonly policy: RequestPolicy,
  ) {
    this.filePath = path.join(dataDir, "request-ledger.json");
  }

  async initialize(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const value: unknown = JSON.parse(raw);
      if (!isLedgerFile(value)) throw new Error("点歌记录结构不正确");
      this.requests = value.requests;
      this.prune(Date.now());
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return;
      throw new Error(`无法读取点歌记录：${String(error)}`, { cause: error });
    }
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

    throw new UserVisibleError(
      `“${track.name}”最近已经由 ${duplicate.userName} 点过了，先换一首吧。`,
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
      if (!record?.userName.trim()) return null;
      return {
        requestedByName: record.userName,
        requestedAt: record.requestedAt,
      };
    });
  }

  async record(userId: string, userName: string, track: SpotifyTrack, now = Date.now()): Promise<void> {
    this.requests.push({
      userId,
      userName,
      trackUri: track.uri,
      trackName: track.name,
      artists: track.artists.map((artist) => artist.name).join("、"),
      requestedAt: now,
    });
    this.prune(now);
    await this.save();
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
