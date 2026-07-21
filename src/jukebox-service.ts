import type { AppConfig } from "./config.js";
import { type BotCommand, helpText } from "./commands.js";
import { UserVisibleError } from "./errors.js";
import { RequestLedger } from "./request-ledger.js";
import { SearchSessionStore } from "./search-session-store.js";
import { SpotifyClient } from "./spotify-client.js";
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
    const track = await this.spotify.resolveTrack(query, this.config.policy.allowExplicit);
    return this.queueTrack(track, context);
  }

  private async search(query: string, context: CommandContext): Promise<string> {
    const tracks = await this.spotify.searchTracks(query, this.config.policy.allowExplicit, 5);
    this.searches.save(context, query, tracks);

    const lines = [`🔎 “${query}” 搜索结果：`];
    tracks.forEach((track, index) => {
      const artists = track.artists.map((artist) => artist.name).join("、") || "未知歌手";
      lines.push(`${index + 1}. ${track.name} — ${artists} — ${track.album?.name ?? "未知专辑"}`);
    });
    lines.push("", `请在 ${this.config.policy.searchResultMinutes} 分钟内回复序号，例如“1”或“选择 1”。`);
    return lines.join("\n");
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
    } catch (error) {
      console.warn("无法获取 Spotify 排队信息", error);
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

  const waitingTime = waitingMilliseconds < 60_000
    ? "不到 1 分钟"
    : `约 ${Math.ceil(waitingMilliseconds / 60_000)} 分钟`;
  return `⏳ 预计第 ${targetIndex + 1} 首轮到，${waitingTime}后播放。`;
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
