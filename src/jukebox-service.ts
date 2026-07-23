import type { AppConfig } from "./config.js";
import { type BotCommand, helpText } from "./commands.js";
import type { ChatConnectionState, ChatPlatform } from "./chat-platform.js";
import type { DingTalkConnectionState } from "./dingtalk-bot.js";
import { UserVisibleError } from "./errors.js";
import {
  parseCatalogScopedQuery,
  providerLabel,
  type MusicCatalogPort,
} from "./music-catalog-router.js";
import { isMusicTrackReference } from "./music-track-reference.js";
import type { RecentRequest, RequestLedger } from "./request-ledger.js";
import {
  findUniqueQueueItem,
  playbackRemainingMs,
  projectQueueItems,
} from "./queue-projection.js";
import { SearchSessionStore } from "./search-session-store.js";
import type { SpotifyClient } from "./spotify-client.js";
import {
  rankTracks,
  shouldAutoSelectTrack,
} from "./track-ranking.js";
import type {
  SpotifyPlayableItem,
  SpotifyPlaybackState,
  SpotifyQueue,
  SpotifyTrack,
} from "./spotify-types.js";

export interface CommandContext {
  userId: string;
  userName: string;
  conversationId?: string;
  isLocalAdmin?: boolean;
  platform?: ChatPlatform;
}

export interface JukeboxServiceOptions {
  /** Read lazily so the status command reflects the SDK-owned live state. */
  getDingTalkState?: () => DingTalkConnectionState | undefined;
  /** Active chat entrypoint; supersedes getDingTalkState when provided. */
  getChatState?: () => {
    platform: ChatPlatform;
    state: ChatConnectionState;
  } | undefined;
  /** Primarily useful for deterministic status, history, and session tests. */
  now?: () => number;
  /** Catalog router for Spotify plus optional 网易云/QQ discovery. */
  catalog?: MusicCatalogPort;
}

export type SpotifyCatalogPort = Pick<
  SpotifyClient,
  "searchTracks" | "resolveTrack"
>;
export type PlaybackReadPort = Pick<
  SpotifyClient,
  "getPlaybackState" | "getQueue" | "getDevices" | "getSyncState"
>;
export type PlaybackControlPort = Pick<
  SpotifyClient,
  "addToQueue" | "skipToNext" | "pause" | "resume" | "setVolume"
>;
export type JukeboxSpotifyPort = SpotifyCatalogPort & PlaybackReadPort & PlaybackControlPort;
export type RequestHistoryPort = Pick<
  RequestLedger,
  | "assertTrackNotDuplicate"
  | "record"
  | "getUserSummary"
  | "findUserQueueRequests"
  | "matchQueueRequests"
>;
export type JukeboxConfiguration = Pick<AppConfig, "policy"> & {
  dingtalk: Pick<AppConfig["dingtalk"], "adminUserIds">;
  feishu?: {
    adminUserIds: ReadonlySet<string>;
  };
};

export class JukeboxService {
  private requestChain: Promise<void> = Promise.resolve();
  private readonly searches: SearchSessionStore;
  private readonly getDingTalkState?: JukeboxServiceOptions["getDingTalkState"];
  private readonly getChatState?: JukeboxServiceOptions["getChatState"];
  private readonly now: () => number;
  private readonly catalog: MusicCatalogPort;

  constructor(
    private readonly spotify: JukeboxSpotifyPort,
    private readonly ledger: RequestHistoryPort,
    private readonly config: JukeboxConfiguration,
    options: JukeboxServiceOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.getDingTalkState = options.getDingTalkState;
    this.getChatState = options.getChatState;
    this.catalog = options.catalog ?? spotify;
    this.searches = new SearchSessionStore(config.policy.searchResultMinutes, { now: this.now });
  }

  async execute(command: BotCommand, context: CommandContext): Promise<string> {
    const adminUserIds = context.platform === "feishu"
      ? this.config.feishu?.adminUserIds
      : this.config.dingtalk.adminUserIds;
    const isAdmin = Boolean(context.isLocalAdmin || adminUserIds?.has(context.userId));

    switch (command.kind) {
      case "request":
        return this.serializeRequest(() => this.requestSong(command.query, context));
      case "search":
        return this.search(command.query, context);
      case "select":
        return this.serializeRequest(() => this.selectSearchResult(command.index, context));
      case "current":
        return this.currentSong();
      case "queue":
        return this.queue();
      case "mine":
        return this.mine(context);
      case "identity":
        return `${context.platform === "feishu" ? "飞书 Open ID" : "钉钉用户 ID"}：${context.userId}`;
      case "status":
        return this.status();
      case "cancelSelection":
        return this.cancelSelection(context);
      case "devices":
        return this.devices();
      case "skip":
        await this.spotify.skipToNext();
        return "⏭️ 已切到下一首。";
      case "pause":
        this.assertAdmin(isAdmin);
        await this.spotify.pause();
        return "⏸️ 已暂停播放。";
      case "resume":
        this.assertAdmin(isAdmin);
        await this.spotify.resume();
        return "▶️ 已继续播放。";
      case "volume":
        this.assertAdmin(isAdmin);
        await this.spotify.setVolume(command.percent);
        return `🔊 音量已设为 ${command.percent}%。`;
      case "help":
        return helpText(isAdmin);
      case "unknown":
        return `没看懂“${command.original}”。\n\n${helpText(isAdmin)}`;
    }
  }

  refreshConfiguration(): void {
    this.searches.updateTtlMinutes(this.config.policy.searchResultMinutes);
  }

  private async requestSong(query: string, context: CommandContext): Promise<string> {
    if (isMusicTrackReference(query)) {
      const track = await this.catalog.resolveTrack(query, this.config.policy.allowExplicit);
      return this.queueTrack(track, context);
    }

    const tracks = await this.findRankedTracks(query);
    const first = tracks[0];
    if (first && shouldAutoSelectTrack(query, tracks)) return this.queueTrack(first, context);

    const candidates = tracks.slice(0, 5);
    this.searches.save(context, query, candidates);
    return formatSearchResults(query, candidates, this.config.policy.searchResultMinutes, true);
  }

  private async search(query: string, context: CommandContext): Promise<string> {
    // A new explicit search invalidates the old selection immediately, even if
    // the upstream search later fails, so a stale numeric reply cannot queue it.
    this.searches.clear(context);
    const tracks = (await this.findRankedTracks(query)).slice(0, 5);
    this.searches.save(context, query, tracks);
    return formatSearchResults(query, tracks, this.config.policy.searchResultMinutes, false);
  }

  private async findRankedTracks(query: string): Promise<SpotifyTrack[]> {
    const tracks = await this.catalog.searchTracks(query, this.config.policy.allowExplicit, 10);
    const ranked = rankTracks(parseCatalogScopedQuery(query)?.query ?? query, tracks);
    if (ranked.length > 0) return ranked;
    throw new UserVisibleError(
      `没有搜到“${query}”，可以换成“歌名 歌手”或“歌名 专辑名”再试。`,
      "TRACK_NOT_FOUND",
    );
  }

  private async selectSearchResult(index: number, context: CommandContext): Promise<string> {
    const track = this.searches.get(context, index);
    const response = await this.queueTrack(track, context);
    this.searches.consume(context);
    return response;
  }

  private async queueTrack(track: SpotifyTrack, context: CommandContext): Promise<string> {
    try {
      this.ledger.assertTrackNotDuplicate(track, this.now());
    } catch (error) {
      if (error instanceof UserVisibleError && error.code === "DUPLICATE_TRACK") {
        const existing = await this.findExistingQueuedTrack(track);
        if (existing) return existing;
      }
      throw error;
    }
    const device = await this.spotify.addToQueue(track);
    const recordResult = await this.ledger.record(context.userId, context.userName, track, this.now());
    const queueEstimate = await this.getQueueEstimate(track);

    const lines = [
      "✅ 已加入播放队列",
      `🎵 ${trackLabel(track)}`,
      `💿 ${track.album?.name ?? "未知专辑"} · ${formatDuration(track.duration_ms)}`,
      `🔈 ${device.name}`,
      queueEstimate,
    ];
    if (track.catalog_source) {
      lines.splice(
        3,
        0,
        `🔗 来源：${providerLabel(track.catalog_source.provider)}（已匹配到 Spotify）`,
      );
    }
    if (recordResult?.persisted === false) {
      lines.push("⚠️ 已入队，但本地点歌记录暂未保存，请勿重复提交。管理员请检查 data 目录。");
    }
    return lines.join("\n");
  }

  private async getQueueEstimate(track: SpotifyTrack): Promise<string> {
    try {
      const [playback, queue] = await Promise.all([
        this.spotify.getPlaybackState(),
        this.spotify.getQueue(),
      ]);
      return formatQueueEstimate(track, playback, queue);
    } catch {
      // SpotifyClient owns structured failure logging; avoid duplicating errors here.
      return "ℹ️ 排队信息暂不可用。";
    }
  }

  private async findExistingQueuedTrack(track: SpotifyTrack): Promise<string | null> {
    try {
      const [playback, queue] = await Promise.all([
        this.spotify.getPlaybackState(),
        this.spotify.getQueue(),
      ]);
      const projection = projectQueueItems(queue.queue, playbackRemainingMs(playback));
      const target = findUniqueQueueItem(
        projection,
        (item) => sameSpotifyItem(item, track),
      );
      if (!target) return null;

      const attribution = this.ledger.matchQueueRequests(queue.queue, this.now())[target.index];
      if (!attribution) return null;
      const wait = target.estimatedWaitMs === null
        ? "等待时间暂不可用。"
        : `${formatRelativeWait(target.estimatedWaitMs)}后播放。`;
      return [
        `ℹ️ “${track.name}”已经在队列中，由 ${attribution.requestedByName} 点播。`,
        `⏳ 当前第 ${target.position} 首，${wait}`,
      ].join("\n");
    } catch {
      // The original conservative duplicate message remains the fallback.
      return null;
    }
  }

  private serializeRequest<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.requestChain.then(operation, operation);
    this.requestChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async currentSong(): Promise<string> {
    const playback = await this.spotify.getPlaybackState();
    if (!playback?.item) return "当前没有检测到正在播放的曲目。";

    const status = playback.is_playing ? "▶️ 正在播放" : "⏸️ 已暂停";
    const progress = `${formatDuration(playback.progress_ms ?? 0)} / ${formatDuration(playback.item.duration_ms)}`;
    return [status, `🎵 ${trackLabel(playback.item)}`, `⏱️ ${progress}`, `🔈 ${playback.device?.name ?? "未知设备"}`].join("\n");
  }

  private async queue(): Promise<string> {
    const [queue, playback] = await Promise.all([
      this.spotify.getQueue(),
      this.spotify.getPlaybackState().catch(() => undefined),
    ]);
    const projection = projectQueueItems(queue.queue, playbackRemainingMs(playback));
    const attributions = this.ledger.matchQueueRequests(queue.queue, this.now());
    const upcoming = projection.items.slice(0, 8);
    const lines = [
      queue.currently_playing ? `正在播放：${trackLabel(queue.currently_playing)}` : "当前没有播放曲目",
      "",
      "接下来：",
    ];

    if (upcoming.length === 0) lines.push("（队列为空）");
    else upcoming.forEach((entry) => {
      const attribution = attributions[entry.index];
      const details = [
        attribution ? `由 ${attribution.requestedByName} 点` : null,
        entry.estimatedWaitMs === null ? null : `${formatRelativeWait(entry.estimatedWaitMs)}后`,
      ].filter((value): value is string => Boolean(value));
      const suffix = details.length > 0 ? ` · ${details.join(" · ")}` : "";
      lines.push(`${entry.position}. ${trackLabel(entry.item)}${suffix}`);
    });
    if (projection.items.length > upcoming.length) {
      lines.push(`…另有 ${projection.items.length - upcoming.length} 首`);
    }
    return lines.join("\n");
  }

  private async mine(context: CommandContext): Promise<string> {
    const now = this.now();
    const summary = this.ledger.getUserSummary(context.userId, now);
    const lines = ["🎧 我的点歌", "", "最近点过："];
    if (summary.recentRequests.length === 0) {
      lines.push("（暂无记录）", "", "排队中：暂无可匹配的点歌。");
      return lines.join("\n");
    }
    summary.recentRequests.forEach((record, index) => {
      lines.push(`${index + 1}. ${recentRequestLabel(record)}`);
    });

    const [playbackResult, queueResult] = await Promise.allSettled([
      this.spotify.getPlaybackState(),
      this.spotify.getQueue(),
    ]);
    lines.push("", "排队中：");
    if (queueResult.status === "rejected") {
      lines.push("排队信息暂不可用。");
      return lines.join("\n");
    }

    const queue = queueResult.value;
    const playback = playbackResult.status === "fulfilled" ? playbackResult.value : undefined;
    const projection = projectQueueItems(queue.queue, playbackRemainingMs(playback));
    const matches = this.ledger.findUserQueueRequests(context.userId, queue.queue, now);
    matches.forEach((match) => {
      const projected = projection.items[match.position - 1];
      if (!projected) return;
      const wait = projected.estimatedWaitMs === null
        ? "等待时间暂不可用"
        : `${formatRelativeWait(projected.estimatedWaitMs)}后`;
      lines.push(
        `第 ${projected.position} 首 · ${trackLabel(projected.item)} · ${wait}`,
      );
    });
    if (matches.length === 0) lines.push("暂无可可靠匹配的点歌。");
    return lines.join("\n");
  }

  private async devices(): Promise<string> {
    const devices = await this.spotify.getDevices();
    if (devices.length === 0) return "没有发现 Spotify 设备。请打开公司电脑上的 Spotify，并先手动播放一次。";

    return [
      "Spotify 设备：",
      ...devices.map((device) => {
        const active = device.is_active ? "🟢" : "⚪";
        const restricted = device.is_restricted ? "（不可控制）" : "";
        const volume = device.volume_percent === null ? "音量未知" : `音量 ${device.volume_percent}%`;
        return `${active} ${device.name} · ${device.type} · ${volume}${restricted}`;
      }),
    ].join("\n");
  }

  private status(): string {
    const now = this.now();
    const sync = this.spotify.getSyncState();
    const activeChat = this.getChatState?.();
    const bot = activeChat?.state ?? this.getDingTalkState?.();
    const platformLabel = activeChat?.platform === "feishu" ? "飞书" : "钉钉";
    const syncLabel = {
      fresh: "已同步",
      stale: "等待刷新",
      rate_limited: "Spotify 限流中",
      offline: "Spotify 暂不可达",
    }[sync.status];
    const lines = ["📡 运行状态", `Spotify：${syncLabel}`];

    if (sync.lastSuccessfulAt) {
      lines.push(`最后同步：${formatStatusAge(sync.lastSuccessfulAt, now)}`);
    } else {
      lines.push("最后同步：暂无成功记录");
    }
    if (sync.nextRetryAt) {
      lines.push(`下次 API 重试：${formatStatusCountdown(sync.nextRetryAt, now)}`);
    } else if (sync.nextCheckAt) {
      lines.push(`下次连通检查：${formatStatusCountdown(sync.nextCheckAt, now)}`);
    }

    if (!bot) {
      lines.push("聊天机器人：状态暂不可用");
    } else {
      const botLabel = bot.connected
        ? (bot.reconnecting ? "重连中" : "已连接")
        : bot.reconnecting ? "重连中" : "未连接";
      lines.push(`${platformLabel}：${botLabel} · 积压 ${bot.queuedMessages} · 已丢弃 ${bot.droppedMessages}`);
    }
    return lines.join("\n");
  }

  private cancelSelection(context: CommandContext): string {
    return this.searches.cancel(context)
      ? "✅ 已取消本次候选选择。"
      : "当前没有待选择的搜索结果。";
  }

  private assertAdmin(isAdmin: boolean): void {
    if (!isAdmin) {
      throw new UserVisibleError("这个播放器控制命令仅管理员可用。", "ADMIN_ONLY");
    }
  }
}

function formatQueueEstimate(
  requestedTrack: SpotifyTrack,
  playback: SpotifyPlaybackState | undefined,
  queue: SpotifyQueue,
): string {
  const projection = projectQueueItems(queue.queue, playbackRemainingMs(playback));
  const target = findUniqueQueueItem(
    projection,
    (item) => sameSpotifyItem(item, requestedTrack),
  );
  if (!target) return "ℹ️ 排队信息暂不可用。";
  const waitingMilliseconds = target.estimatedWaitMs;
  if (waitingMilliseconds === null) {
    return `⏳ 预计第 ${target.position} 首轮到，等待时间暂不可用。`;
  }

  const waitingTime = waitingMilliseconds < 60_000
    ? "不到 1 分钟"
    : `约 ${Math.ceil(waitingMilliseconds / 60_000)} 分钟`;
  return `⏳ 预计第 ${target.position} 首轮到，${waitingTime}后播放。`;
}

function formatSearchResults(
  query: string,
  tracks: readonly SpotifyTrack[],
  expiresInMinutes: number,
  needsChoice: boolean,
): string {
  const heading = needsChoice
    ? `🔎 “${query}”有多个可能结果，请选择：`
    : `🔎 “${query}” 搜索结果：`;
  const lines = [heading];
  tracks.forEach((track, index) => {
    const artists = track.artists.map((artist) => artist.name).join("、") || "未知歌手";
    const source = track.catalog_source
      ? ` · ${providerLabel(track.catalog_source.provider)}来源`
      : "";
    lines.push(
      `${index + 1}. ${track.name} — ${artists} — ${track.album?.name ?? "未知专辑"} · ${formatDuration(track.duration_ms)}${source}`,
    );
  });
  lines.push("", `请在 ${expiresInMinutes} 分钟内回复序号，例如“1”或“选择 1”。`);
  return lines.join("\n");
}

function recentRequestLabel(record: RecentRequest): string {
  return `${record.trackName} — ${record.artists || "未知歌手"}`;
}

function formatRelativeWait(milliseconds: number): string {
  if (milliseconds < 60_000) return "不到 1 分钟";
  return `约 ${Math.ceil(milliseconds / 60_000)} 分钟`;
}

function formatStatusAge(value: string, now: number): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "时间未知";
  const elapsed = Math.max(0, now - timestamp);
  if (elapsed < 10_000) return "刚刚";
  if (elapsed < 60_000) return `${Math.ceil(elapsed / 1_000)} 秒前`;
  return `${Math.ceil(elapsed / 60_000)} 分钟前`;
}

function formatStatusCountdown(value: string, now: number): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "时间未知";
  const remaining = Math.max(0, timestamp - now);
  if (remaining < 1_000) return "现在";
  if (remaining < 60_000) return `${Math.ceil(remaining / 1_000)} 秒后`;
  return `${Math.ceil(remaining / 60_000)} 分钟后`;
}

function sameSpotifyItem(left: SpotifyPlayableItem, right: SpotifyTrack): boolean {
  return Boolean(
    (right.uri && left.uri === right.uri) ||
    (right.id && left.id === right.id),
  );
}

export function trackLabel(item: SpotifyPlayableItem): string {
  if ("artists" in item) {
    const artists = item.artists.map((artist) => artist.name).join("、") || "未知歌手";
    return `${item.name} — ${artists}`;
  }
  return `${item.name} — ${item.show?.name ?? "播客"}`;
}

export function formatDuration(milliseconds: number): string {
  const safeMilliseconds = Number.isFinite(milliseconds) ? milliseconds : 0;
  const totalSeconds = Math.max(0, Math.floor(safeMilliseconds / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
