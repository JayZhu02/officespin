import type { AppConfig } from "./config.js";
import { type BotCommand, helpText } from "./commands.js";
import { UserVisibleError } from "./errors.js";
import { RequestLedger, type RecentRequest } from "./request-ledger.js";
import { SearchSessionStore } from "./search-session-store.js";
import { SpotifyClient } from "./spotify-client.js";
import {
  isSpotifyTrackReference,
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
}

export class JukeboxService {
  private requestChain: Promise<void> = Promise.resolve();
  private readonly searches: SearchSessionStore;

  constructor(
    private readonly spotify: SpotifyClient,
    private readonly ledger: RequestLedger,
    private readonly config: AppConfig,
  ) {
    this.searches = new SearchSessionStore(config.policy.searchResultMinutes);
  }

  async execute(command: BotCommand, context: CommandContext): Promise<string> {
    const isAdmin = Boolean(context.isLocalAdmin || this.config.dingtalk.adminUserIds.has(context.userId));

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

  private async requestSong(query: string, context: CommandContext): Promise<string> {
    this.ledger.assertUserCanRequest(context.userId);
    if (isSpotifyTrackReference(query)) {
      const track = await this.spotify.resolveTrack(query, this.config.policy.allowExplicit);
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
    const tracks = (await this.findRankedTracks(query)).slice(0, 5);
    this.searches.save(context, query, tracks);
    return formatSearchResults(query, tracks, this.config.policy.searchResultMinutes, false);
  }

  private async findRankedTracks(query: string): Promise<SpotifyTrack[]> {
    const tracks = await this.spotify.searchTracks(query, this.config.policy.allowExplicit, 10);
    const ranked = rankTracks(query, tracks);
    if (ranked.length > 0) return ranked;
    throw new UserVisibleError(
      `没有搜到“${query}”，可以换成“歌名 歌手”或“歌名 专辑名”再试。`,
      "TRACK_NOT_FOUND",
    );
  }

  private async selectSearchResult(index: number, context: CommandContext): Promise<string> {
    const track = this.searches.get(context, index);
    this.ledger.assertUserCanRequest(context.userId);
    const response = await this.queueTrack(track, context);
    this.searches.consume(context);
    return response;
  }

  private async queueTrack(track: SpotifyTrack, context: CommandContext): Promise<string> {
    this.ledger.assertTrackNotDuplicate(track);
    const device = await this.spotify.addToQueue(track);
    await this.ledger.record(context.userId, context.userName, track);
    const queueEstimate = await this.getQueueEstimate(track);

    return [
      "✅ 已加入播放队列",
      `🎵 ${trackLabel(track)}`,
      `💿 ${track.album?.name ?? "未知专辑"} · ${formatDuration(track.duration_ms)}`,
      `🔈 ${device.name}`,
      queueEstimate,
    ].join("\n");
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
    const queue = await this.spotify.getQueue();
    const upcoming = queue.queue.slice(0, 8);
    const lines = [
      queue.currently_playing ? `正在播放：${trackLabel(queue.currently_playing)}` : "当前没有播放曲目",
      "",
      "接下来：",
    ];

    if (upcoming.length === 0) lines.push("（队列为空）");
    else upcoming.forEach((track, index) => lines.push(`${index + 1}. ${trackLabel(track)}`));
    if (queue.queue.length > upcoming.length) lines.push(`…另有 ${queue.queue.length - upcoming.length} 首`);
    return lines.join("\n");
  }

  private async mine(context: CommandContext): Promise<string> {
    const now = Date.now();
    const summary = this.ledger.getUserSummary(context.userId, now);
    const lines = [
      "🎧 我的点歌",
      `额度：已用 ${summary.used}/${this.config.policy.maxRequestsPerUser} 首，剩余 ${summary.remaining} 首。`,
    ];

    if (summary.resetAt !== null) {
      lines.push(`下次恢复：${formatRelativeWait(summary.resetAt - now)}。`);
    }

    lines.push("", "最近点过：");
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
    const attributions = this.ledger.matchQueueRequests(queue.queue, now);
    const ownRequests = new Set(
      summary.recentRequests.map((record) => requestIdentity(record.trackUri, record.requestedAt)),
    );
    let matched = 0;

    queue.queue.forEach((item, index) => {
      const attribution = attributions[index];
      if (!attribution || !ownRequests.has(requestIdentity(item.uri, attribution.requestedAt))) return;
      matched += 1;
      const wait = estimateQueueWaitMilliseconds(index, playback, queue);
      lines.push(`第 ${index + 1} 首 · ${trackLabel(item)} · ${formatRelativeWait(wait)}后`);
    });
    if (matched === 0) lines.push("暂无可可靠匹配的点歌。");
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
  let targetIndex = -1;
  queue.queue.forEach((item, index) => {
    if (sameSpotifyItem(item, requestedTrack)) targetIndex = index;
  });

  if (targetIndex < 0) return "ℹ️ 排队信息暂不可用。";
  const waitingMilliseconds = estimateQueueWaitMilliseconds(targetIndex, playback, queue);

  const waitingTime = waitingMilliseconds < 60_000
    ? "不到 1 分钟"
    : `约 ${Math.ceil(waitingMilliseconds / 60_000)} 分钟`;
  return `⏳ 预计第 ${targetIndex + 1} 首轮到，${waitingTime}后播放。`;
}

function estimateQueueWaitMilliseconds(
  targetIndex: number,
  playback: SpotifyPlaybackState | undefined,
  queue: SpotifyQueue,
): number {
  const currentDuration = finiteDuration(playback?.item?.duration_ms);
  const currentProgress = Number.isFinite(playback?.progress_ms)
    ? (playback?.progress_ms ?? 0)
    : 0;
  let waitingMilliseconds = playback?.item
    ? Math.max(currentDuration - currentProgress, 0)
    : 0;

  for (let index = 0; index < targetIndex; index += 1) {
    waitingMilliseconds += finiteDuration(queue.queue[index]?.duration_ms);
  }
  return waitingMilliseconds;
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
    lines.push(
      `${index + 1}. ${track.name} — ${artists} — ${track.album?.name ?? "未知专辑"} · ${formatDuration(track.duration_ms)}`,
    );
  });
  lines.push("", `请在 ${expiresInMinutes} 分钟内回复序号，例如“1”或“选择 1”。`);
  return lines.join("\n");
}

function recentRequestLabel(record: RecentRequest): string {
  return `${record.trackName} — ${record.artists || "未知歌手"}`;
}

function requestIdentity(trackUri: string, requestedAt: number): string {
  return `${trackUri}\u0000${requestedAt}`;
}

function formatRelativeWait(milliseconds: number): string {
  if (milliseconds < 60_000) return "不到 1 分钟";
  return `约 ${Math.ceil(milliseconds / 60_000)} 分钟`;
}

function sameSpotifyItem(left: SpotifyPlayableItem, right: SpotifyTrack): boolean {
  return Boolean(
    (right.uri && left.uri === right.uri) ||
    (right.id && left.id === right.id),
  );
}

function finiteDuration(milliseconds: number | undefined): number {
  return Number.isFinite(milliseconds) ? Math.max(milliseconds ?? 0, 0) : 0;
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
