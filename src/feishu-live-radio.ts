import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

import {
  buildLiveRadioCard,
  collectReplyCoverImageUrls,
  type CoverImageKeyMap,
  type FeishuCard2,
} from "./feishu-cards.js";
import type { JukeboxReply } from "./jukebox-reply.js";

const LIVE_RADIO_FILE_NAME = "feishu-live-radio.json";
const MAX_TRACKED_CARDS = 50;

export interface TrackedLiveRadioCard {
  chatId: string;
  messageId: string;
  updatedAt: number;
}

export interface FeishuLiveRadioManagerOptions {
  dataDir: string;
  isReady: () => boolean;
  getRadioSnapshot: () => Promise<Extract<JukeboxReply, { kind: "radio" }>>;
  resolveCovers: (reply: JukeboxReply) => Promise<CoverImageKeyMap>;
  patchCard: (messageId: string, card: FeishuCard2) => Promise<"patched" | "not_found" | "failed">;
  now?: () => number;
}

/**
 * Tracks pinned Feishu "Live Radio" dashboard cards per chat and automatically
 * patches them in place whenever playback state or queue order changes.
 */
export class FeishuLiveRadioManager {
  private readonly filePath: string;
  private readonly cardsByChat = new Map<string, TrackedLiveRadioCard>();
  private readonly messageIdToChatId = new Map<string, string>();
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private refreshing = false;
  private lastFingerprint: string | null = null;
  private persistTail: Promise<void> = Promise.resolve();

  constructor(private readonly options: FeishuLiveRadioManagerOptions) {
    this.filePath = path.join(options.dataDir, LIVE_RADIO_FILE_NAME);
    this.now = options.now ?? Date.now;
  }

  async initialize(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as { cards?: unknown };
      if (!Array.isArray(parsed?.cards)) return;
      for (const entry of parsed.cards) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const chatId = typeof record.chatId === "string" ? record.chatId.trim() : "";
        const messageId = typeof record.messageId === "string" ? record.messageId.trim() : "";
        const updatedAt = typeof record.updatedAt === "number" ? record.updatedAt : this.now();
        if (!chatId || !messageId) continue;
        this.cardsByChat.set(chatId, { chatId, messageId, updatedAt });
        this.messageIdToChatId.set(messageId, chatId);
      }
    } catch {
      // Missing or invalid state file starts cleanly.
    }
  }

  track(chatId: string, messageId: string): void {
    const cleanChat = chatId.trim();
    const cleanMsg = messageId.trim();
    if (!cleanChat || !cleanMsg) return;
    const previous = this.cardsByChat.get(cleanChat);
    if (previous) {
      this.messageIdToChatId.delete(previous.messageId);
    }
    this.cardsByChat.delete(cleanChat);
    this.cardsByChat.set(cleanChat, {
      chatId: cleanChat,
      messageId: cleanMsg,
      updatedAt: this.now(),
    });
    this.messageIdToChatId.set(cleanMsg, cleanChat);

    while (this.cardsByChat.size > MAX_TRACKED_CARDS) {
      const oldestKey = this.cardsByChat.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cardsByChat.get(oldestKey);
      if (oldest) this.messageIdToChatId.delete(oldest.messageId);
      this.cardsByChat.delete(oldestKey);
    }
    void this.schedulePersist();
  }

  flush(): Promise<void> {
    return this.persistTail;
  }

  getChatIdForMessage(messageId: string): string | undefined {
    return this.messageIdToChatId.get(messageId.trim());
  }

  listTracked(): TrackedLiveRadioCard[] {
    return [...this.cardsByChat.values()];
  }

  start(intervalMs = 10_000): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      void this.refreshAll(false);
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Refreshes all tracked live-radio cards. When `force` is false, skips API
   * calls if the playback/queue fingerprint has not meaningfully changed.
   */
  async refreshAll(force = false): Promise<number> {
    if (this.refreshing || this.cardsByChat.size === 0 || !this.options.isReady()) {
      return 0;
    }
    this.refreshing = true;
    try {
      const snapshot = await this.options.getRadioSnapshot();
      const fingerprint = buildRadioFingerprint(snapshot);
      if (!force && fingerprint === this.lastFingerprint) {
        return 0;
      }
      const coverKeys = collectReplyCoverImageUrls(snapshot).length > 0
        ? await this.options.resolveCovers(snapshot)
        : new Map<string, string>();
      const card = buildLiveRadioCard(snapshot, coverKeys);

      let patchedCount = 0;
      let removedAny = false;
      for (const tracked of [...this.cardsByChat.values()]) {
        const result = await this.options.patchCard(tracked.messageId, card);
        if (result === "patched") {
          patchedCount += 1;
        } else if (result === "not_found") {
          this.cardsByChat.delete(tracked.chatId);
          this.messageIdToChatId.delete(tracked.messageId);
          removedAny = true;
        }
      }
      this.lastFingerprint = fingerprint;
      if (removedAny) {
        await this.schedulePersist();
      }
      return patchedCount;
    } catch {
      return 0;
    } finally {
      this.refreshing = false;
    }
  }

  private schedulePersist(): Promise<void> {
    const run = this.persistTail.then(() => this.persist(), () => this.persist());
    this.persistTail = run.then(
      () => undefined,
      () => undefined,
    );
    return this.persistTail;
  }

  private async persist(): Promise<void> {
    await mkdir(this.options.dataDir, { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    const payload = { version: 1, cards: [...this.cardsByChat.values()] };
    await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    await rename(tempPath, this.filePath);
  }
}

export function buildRadioFingerprint(reply: Extract<JukeboxReply, { kind: "radio" }>): string {
  const itemUri = reply.playback?.item?.uri ?? "";
  const isPlaying = Boolean(reply.playback?.is_playing);
  const volume = reply.playback?.device?.volume_percent ?? -1;
  const deviceId = reply.playback?.device?.id ?? "";
  // Quantize progress to 15-second buckets so the progress bar moves smoothly without excessive patches.
  const progressBucket = Math.floor((reply.playback?.progress_ms ?? 0) / 15_000);
  const upcomingUris = reply.upcoming.map((entry) => entry.item.uri ?? entry.item.name).join(",");
  return [
    itemUri,
    isPlaying ? "1" : "0",
    volume,
    deviceId,
    progressBucket,
    reply.currentlyPlayingRequestedByName ?? "",
    reply.currentSkipVotes ?? 0,
    reply.totalUpcoming,
    upcomingUris,
  ].join("|");
}
