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
    const longestWindowMinutes = Math.max(
      this.policy.requestWindowMinutes,
      this.policy.duplicateWindowMinutes,
      24 * 60,
    );
    const cutoff = now - longestWindowMinutes * 60_000;
    this.requests = this.requests.filter((record) => record.requestedAt > cutoff);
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
