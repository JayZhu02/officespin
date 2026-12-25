import type { AppConfig } from "./config.js";
import { formatChineseArtistsList, toSimplifiedChinese } from "./chinese-music-matching.js";
import { type BotCommand, helpText } from "./commands.js";
import type { ChatConnectionState, ChatPlatform } from "./chat-platform.js";
import type { LyricsResponse, OfficeAutomationSettings } from "./control-api.js";
import type { DingTalkConnectionState } from "./dingtalk-bot.js";
import { UserVisibleError } from "./errors.js";
import type { JukeboxReply, MineQueuedEntry, QueueCardEntry } from "./jukebox-reply.js";
import {
  parseCatalogScopedQuery,
  providerLabel,
  type MusicCatalogPort,
} from "./music-catalog-router.js";
import { containsMusicShareUrl } from "./music-share-resolver.js";
import { isMusicTrackReference } from "./music-track-reference.js";
import { parseSpotifyPlaylistReference } from "./spotify-track-reference.js";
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
  /** Optional dynamic office track/artist/URI blocklist. */
  getBlockedTerms?: () => readonly string[];
  /** Optional synced/plain lyrics lookup service. */
  lyricsService?: {
    lookup(params: {
      trackName: string;
      artistName: string;
      durationMs?: number;
    }): Promise<LyricsResponse>;
  };
  /** Optional office automation store for reading & toggling schedules from chat. */
  automationStore?: {
    getSettings(): Promise<OfficeAutomationSettings>;
    updateSettings(value: unknown): Promise<OfficeAutomationSettings>;
  };
  /** Optional office automation runner for overtime one-off auto-pause skip. */
  automationRunner?: {
    skipTodayAutoPause(overrideNow?: Date): void;
    restoreTodayAutoPause(overrideNow?: Date): void;
    isTodayAutoPauseSkipped(overrideNow?: Date): boolean;
  };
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
export type JukeboxSpotifyPort = SpotifyCatalogPort
  & PlaybackReadPort
  & PlaybackControlPort
  & Partial<Pick<SpotifyClient, "getPlaylistTracks" | "selectDevice">>;
export type RequestHistoryPort = Pick<
  RequestLedger,
  | "assertTrackNotDuplicate"
  | "record"
  | "getUserSummary"
  | "findUserQueueRequests"
  | "matchQueueRequests"
> & Partial<Pick<RequestLedger, "matchTrackRequest" | "getLeaderboard" | "getRecentHistory">>;
export type JukeboxConfiguration = Pick<AppConfig, "policy"> & {
  dingtalk: Pick<AppConfig["dingtalk"], "adminUserIds">;
  feishu?: {
    adminUserIds?: ReadonlySet<string>;
    replyInThread?: boolean;
  };
  wecom?: {
    adminUserIds?: ReadonlySet<string>;
  };
};

export interface ExecuteRichOptions {
  /** When true, keyword song requests always return candidate choices for cards. */
  preferSearchCard?: boolean;
  /** When true, unrecognized text (except malformed volume commands) triggers song search. */
  treatUnknownAsSearch?: boolean;
}

export class JukeboxService {
  private requestChain: Promise<void> = Promise.resolve();
  private lastSkipAt: number | null = null;
  private skipVoteState: { trackKey: string; voters: Map<string, string> } | null = null;
  private readonly searches: SearchSessionStore;
  private readonly getDingTalkState?: JukeboxServiceOptions["getDingTalkState"];
  private readonly getChatState?: JukeboxServiceOptions["getChatState"];
  private readonly now: () => number;
  private readonly catalog: MusicCatalogPort;
  private readonly getBlockedTerms?: () => readonly string[];
  private readonly lyricsService?: JukeboxServiceOptions["lyricsService"];
  private readonly automationStore?: JukeboxServiceOptions["automationStore"];
  private readonly automationRunner?: JukeboxServiceOptions["automationRunner"];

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
    this.getBlockedTerms = options.getBlockedTerms;
    this.lyricsService = options.lyricsService;
    this.automationStore = options.automationStore;
    this.automationRunner = options.automationRunner;
    this.searches = new SearchSessionStore(config.policy.searchResultMinutes, { now: this.now });
  }

  async execute(command: BotCommand, context: CommandContext): Promise<string> {
    const reply = await this.executeRich(command, context, { preferSearchCard: false });
    return reply.text;
  }

  async executeRich(
    command: BotCommand,
    context: CommandContext,
    options: ExecuteRichOptions = {},
  ): Promise<JukeboxReply> {
    const isAdmin = this.isAdminContext(context);
    const preferSearchCard = options.preferSearchCard ?? false;

    switch (command.kind) {
      case "request":
        return this.serializeRequest(() =>
          this.requestSongRich(command.query, context, preferSearchCard));
      case "playlist":
        return this.serializeRequest(() =>
          this.queuePlaylistRich(command.query, context));
      case "search":
        return this.searchRich(command.query, context);
      case "select":
        return this.serializeRequest(() => this.selectSearchResultRich(command.index, context));
      case "current":
        return this.currentSongRich(isAdmin);
      case "queue":
        return this.queueRich();
      case "radio":
        return this.radioRich();
      case "lyrics":
        return this.lyricsRich();
      case "automation":
        return this.automationRich(isAdmin);
      case "mine":
        return this.mineRich(context);
      case "leaderboard":
        return this.leaderboardRich(command.period ?? "all");
      case "random":
        return this.serializeRequest(() => this.randomPickRich(context));
      case "identity": {
        const label = context.platform === "feishu"
          ? "飞书 Open ID"
          : context.platform === "wecom"
            ? "企业微信 UserID"
            : "钉钉用户 ID";
        return {
          kind: "text",
          text: `${label}：${context.userId}`,
        };
      }
      case "status":
        return this.statusRich();
      case "cancelSelection":
        return this.cancelSelectionRich(context);
      case "devices":
        return this.devicesRich(isAdmin);
      case "switchDevice":
        return this.switchDeviceByQueryRich(command.query, context);
      case "skip": {
        const cooldownSeconds = this.config.policy.skipCooldownSeconds ?? 0;
        const now = this.now();
        if (!isAdmin && cooldownSeconds > 0 && this.lastSkipAt !== null) {
          const elapsedMs = now - this.lastSkipAt;
          const cooldownMs = cooldownSeconds * 1_000;
          if (elapsedMs < cooldownMs) {
            const remainingSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1_000));
            throw new UserVisibleError(
              `刚刚才切过歌，请等待 ${remainingSeconds} 秒后再切。`,
              "SKIP_COOLDOWN",
            );
          }
        }
        const actor = context.userName.trim();
        const voteThreshold = Math.max(1, this.config.policy.skipVoteThreshold ?? 1);
        if (!isAdmin && voteThreshold > 1) {
          const playback = await this.spotify.getPlaybackState().catch(() => undefined);
          const trackKey = playback?.item?.uri ?? playback?.item?.id ?? "__active__";
          const trackName = playback?.item?.name;
          if (!this.skipVoteState || this.skipVoteState.trackKey !== trackKey) {
            this.skipVoteState = { trackKey, voters: new Map() };
          }
          this.skipVoteState.voters.set(context.userId, actor || "群友");
          const voters = [...this.skipVoteState.voters.values()];
          if (voters.length < voteThreshold) {
            return {
              kind: "skip_vote",
              ...(trackName ? { trackName } : {}),
              currentVotes: voters.length,
              requiredVotes: voteThreshold,
              voters,
              text: `🗳️ 切歌投票中（${voters.length}/${voteThreshold}）：${voters.join("、")} 已投票，还差 ${voteThreshold - voters.length} 人即可切歌。`,
            };
          }
          this.skipVoteState = null;
          await this.spotify.skipToNext();
          this.lastSkipAt = now;
          return {
            kind: "skipped",
            text: `⏭️ 切歌投票通过（${voters.length}/${voteThreshold}，${voters.join("、")}），已切到下一首。`,
          };
        }

        this.skipVoteState = null;
        await this.spotify.skipToNext();
        this.lastSkipAt = now;
        return {
          kind: "skipped",
          text: actor ? `⏭️ 由 ${actor} 切到下一首。` : "⏭️ 已切到下一首。",
        };
      }
      case "pause":
        this.assertAdmin(isAdmin);
        await this.spotify.pause();
        return { kind: "text", text: "⏸️ 已暂停播放。" };
      case "resume":
        this.assertAdmin(isAdmin);
        await this.spotify.resume();
        return { kind: "text", text: "▶️ 已继续播放。" };
      case "volume":
        this.assertAdmin(isAdmin);
        await this.spotify.setVolume(command.percent);
        return { kind: "text", text: `🔊 音量已设为 ${command.percent}%。` };
      case "help":
        return {
          kind: "help",
          text: helpText(isAdmin),
          isAdmin,
          skipVoteThreshold: Math.max(1, this.config.policy.skipVoteThreshold ?? 1),
        };
      case "unknown":
        if (
          options.treatUnknownAsSearch
          && !/^(?:音量|volume)(?:\s|[:：]|$)/i.test(command.original)
        ) {
          return this.serializeRequest(() =>
            this.requestSongRich(command.original, context, preferSearchCard));
        }
        return { kind: "text", text: `没看懂“${command.original}”。\n\n${helpText(isAdmin)}` };
    }
  }

  async selectSearchCandidateBySession(
    sessionId: string,
    index: number,
    context: CommandContext,
  ): Promise<JukeboxReply> {
    return this.serializeRequest(async () => {
      const consumed = this.searches.getConsumedInfo(sessionId);
      if (consumed) {
        const who = consumed.pickedByName ? `由 ${consumed.pickedByName} ` : "";
        throw new UserVisibleError(
          `该选歌卡已${who}选定《${consumed.trackName}》。`,
          "SEARCH_SESSION_ALREADY_PICKED",
        );
      }
      const { track } = this.searches.getBySessionId(sessionId, index);
      const reply = await this.queueTrackRich(track, context);
      this.searches.consumeBySessionId(sessionId, {
        trackName: reply.track.name,
        pickedByName: context.userName,
      });
      return reply;
    });
  }

  cancelSearchBySession(
    sessionId: string,
    requester?: { userId: string; isAdmin?: boolean },
  ): JukeboxReply {
    if (requester) {
      let existing;
      try {
        existing = this.searches.getSessionById(sessionId);
      } catch (error) {
        if (
          error instanceof UserVisibleError
          && (error.code === "SEARCH_SESSION_NOT_FOUND" || error.code === "SEARCH_SESSION_EXPIRED")
        ) {
          return {
            kind: "cancelled",
            cancelled: false,
            text: "该搜索卡片已失效或已处理。",
          };
        }
        throw error;
      }
      if (existing.initiatorUserId !== requester.userId && !requester.isAdmin) {
        throw new UserVisibleError(
          "只有发起搜索的同事或管理员可以取消这张选歌卡。",
          "CANCEL_FORBIDDEN",
        );
      }
    }
    const cancelled = this.searches.cancelBySessionId(sessionId);
    return {
      kind: "cancelled",
      cancelled,
      text: cancelled ? "✅ 已取消本次搜索选歌。" : "该搜索卡片已失效或已处理。",
    };
  }

  async queueTrackUri(
    uri: string,
    context: CommandContext,
  ): Promise<Extract<JukeboxReply, { kind: "queued" }>> {
    const reference = uri.trim();
    if (!reference) {
      throw new UserVisibleError("缺少歌曲标识，无法加入队列。", "INVALID_TRACK_REFERENCE");
    }
    return this.serializeRequest(async () => {
      const track = await this.catalog.resolveTrack(reference, this.config.policy.allowExplicit);
      return this.queueTrackRich(track, context);
    });
  }

  async adjustVolume(
    delta: number,
    context: CommandContext,
  ): Promise<{ volumePercent: number; text: string }> {
    this.assertAdmin(this.isAdminContext(context));
    const playback = await this.spotify.getPlaybackState();
    const currentVolume = playback?.device?.volume_percent ?? 50;
    const nextVolume = Math.min(100, Math.max(0, Math.round(currentVolume + delta)));
    await this.spotify.setVolume(nextVolume);
    return {
      volumePercent: nextVolume,
      text: `🔊 音量已设为 ${nextVolume}%。`,
    };
  }

  async selectDeviceById(
    deviceId: string,
    context: CommandContext,
  ): Promise<{ deviceName: string; text: string }> {
    this.assertAdmin(this.isAdminContext(context));
    if (!this.spotify.selectDevice) {
      throw new UserVisibleError("当前运行环境暂不支持远程切换播放设备。", "DEVICE_SWITCH_UNSUPPORTED");
    }
    const device = await this.spotify.selectDevice(deviceId, false);
    return {
      deviceName: device.name,
      text: `🔈 已将播放设备切换为「${device.name}」。`,
    };
  }

  async toggleAutomationFlag(
    flag: "autoDjEnabled" | "quietHoursEnabled" | "autoPauseEnabled" | "skipTodayAutoPause",
    context: CommandContext,
  ): Promise<{ reply: Extract<JukeboxReply, { kind: "automation" }>; notice: string }> {
    this.assertAdmin(this.isAdminContext(context));
    if (!this.automationStore) {
      throw new UserVisibleError("当前运行环境暂未启用办公自动化配置。", "AUTOMATION_UNAVAILABLE");
    }
    if (flag === "skipTodayAutoPause") {
      if (!this.automationRunner) {
        throw new UserVisibleError("当前运行环境暂不支持临时跳过下班停播。", "AUTOMATION_UNAVAILABLE");
      }
      const currentlySkipped = this.automationRunner.isTodayAutoPauseSkipped();
      if (currentlySkipped) {
        this.automationRunner.restoreTodayAutoPause();
      } else {
        this.automationRunner.skipTodayAutoPause();
      }
      const reply = await this.automationRich(true);
      return {
        reply,
        notice: currentlySkipped
          ? "已恢复今晚下班自动暂停。"
          : "🌙 已开启今晚加班模式：跳过今天下班定时暂停（明天照常）。",
      };
    }

    const current = await this.automationStore.getSettings();
    const nextValue = !current[flag];
    await this.automationStore.updateSettings({
      ...current,
      [flag]: nextValue,
    });
    const labels: Record<"autoDjEnabled" | "quietHoursEnabled" | "autoPauseEnabled", string> = {
      autoDjEnabled: "歌荒自动续播（Auto-DJ）",
      quietHoursEnabled: "午休静音时段",
      autoPauseEnabled: "下班定时暂停",
    };
    const reply = await this.automationRich(true);
    return {
      reply,
      notice: `${nextValue ? "✅ 已开启" : "⏸️ 已关闭"}${labels[flag]}。`,
    };
  }

  async getRadioSnapshot(): Promise<Extract<JukeboxReply, { kind: "radio" }>> {
    return this.radioRich();
  }

  getSkipVoteThreshold(): number {
    return Math.max(1, this.config.policy.skipVoteThreshold ?? 1);
  }

  getSearchPageBySession(
    sessionId: string,
    page: number,
  ): Extract<JukeboxReply, { kind: "search_results" }> {
    const session = this.searches.getSessionById(sessionId);
    const pageSize = 5;
    const maxPage = Math.max(0, Math.ceil(session.tracks.length / pageSize) - 1);
    const normalizedPage = Math.min(Math.max(0, Math.trunc(page)), maxPage);
    const slice = session.tracks.slice(
      normalizedPage * pageSize,
      (normalizedPage + 1) * pageSize,
    );
    return {
      kind: "search_results",
      text: formatSearchResults(
        session.query,
        slice,
        this.config.policy.searchResultMinutes,
        false,
      ),
      sessionId: session.sessionId,
      query: session.query,
      tracks: session.tracks,
      page: normalizedPage,
      initiatedByName: session.initiatorUserName,
      expiresInMinutes: this.config.policy.searchResultMinutes,
      needsChoice: false,
    };
  }

  async searchTracksForWeb(rawQuery: string): Promise<SpotifyTrack[]> {
    const query = rawQuery.trim();
    if (!query) {
      throw new UserVisibleError("请输入要搜索的歌名、歌手或歌曲链接。", "INVALID_SEARCH_QUERY");
    }
    if (isMusicTrackReference(query) || containsMusicShareUrl(query)) {
      const track = await this.catalog.resolveTrack(query, this.config.policy.allowExplicit);
      return [track];
    }
    return (await this.findRankedTracks(query)).slice(0, 10);
  }

  async queueTrackForWeb(
    trackRefOrUri: string,
    requestedByName?: string,
  ): Promise<Extract<JukeboxReply, { kind: "queued" }>> {
    const reference = trackRefOrUri.trim();
    if (!reference) {
      throw new UserVisibleError("缺少歌曲标识，无法加入队列。", "INVALID_TRACK_REFERENCE");
    }
    return this.serializeRequest(async () => {
      const track = await this.catalog.resolveTrack(reference, this.config.policy.allowExplicit);
      const context: CommandContext = {
        userId: "web-console",
        userName: requestedByName?.trim() || "网页控制台",
        isLocalAdmin: true,
      };
      return this.queueTrackRich(track, context);
    });
  }

  async queueRandomForWeb(
    requestedByName?: string,
  ): Promise<Extract<JukeboxReply, { kind: "queued" }>> {
    return this.serializeRequest(() =>
      this.randomPickRich({
        userId: "web-console",
        userName: requestedByName?.trim() || "网页控制台",
        isLocalAdmin: true,
      }));
  }

  async queuePlaylistForWeb(
    rawQuery: string,
    requestedByName?: string,
  ): Promise<Extract<JukeboxReply, { kind: "batch_queued" }>> {
    const query = rawQuery.trim();
    if (!query) {
      throw new UserVisibleError("请输入场景关键词或 Spotify 歌单链接。", "INVALID_PLAYLIST_QUERY");
    }
    return this.serializeRequest(() =>
      this.queuePlaylistRich(query, {
        userId: "web-console",
        userName: requestedByName?.trim() || "网页控制台",
        isLocalAdmin: true,
      }));
  }

  refreshConfiguration(): void {
    this.searches.updateTtlMinutes(this.config.policy.searchResultMinutes);
  }

  private async requestSongRich(
    query: string,
    context: CommandContext,
    preferSearchCard: boolean,
  ): Promise<JukeboxReply> {
    if (isMusicTrackReference(query) || containsMusicShareUrl(query)) {
      const track = await this.catalog.resolveTrack(query, this.config.policy.allowExplicit);
      return this.queueTrackRich(track, context);
    }

    const tracks = await this.findRankedTracks(query);
    const first = tracks[0];
    if (!preferSearchCard && first && shouldAutoSelectTrack(query, tracks)) {
      return this.queueTrackRich(first, context);
    }

    const candidates = tracks.slice(0, 10);
    const session = this.searches.save(context, query, candidates);
    return {
      kind: "search_results",
      text: formatSearchResults(
        query,
        session.tracks.slice(0, 5),
        this.config.policy.searchResultMinutes,
        true,
      ),
      sessionId: session.sessionId,
      query,
      tracks: session.tracks,
      page: 0,
      initiatedByName: session.initiatorUserName,
      expiresInMinutes: this.config.policy.searchResultMinutes,
      needsChoice: true,
    };
  }

  private async searchRich(query: string, context: CommandContext): Promise<JukeboxReply> {
    // A new explicit search invalidates the old selection immediately, even if
    // the upstream search later fails, so a stale numeric reply cannot queue it.
    this.searches.clear(context);
    const tracks = (await this.findRankedTracks(query)).slice(0, 10);
    const session = this.searches.save(context, query, tracks);
    return {
      kind: "search_results",
      text: formatSearchResults(
        query,
        session.tracks.slice(0, 5),
        this.config.policy.searchResultMinutes,
        false,
      ),
      sessionId: session.sessionId,
      query,
      tracks: session.tracks,
      page: 0,
      initiatedByName: session.initiatorUserName,
      expiresInMinutes: this.config.policy.searchResultMinutes,
      needsChoice: false,
    };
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

  private async selectSearchResultRich(
    index: number,
    context: CommandContext,
  ): Promise<JukeboxReply> {
    const track = this.searches.get(context, index);
    const response = await this.queueTrackRich(track, context);
    this.searches.consume(context);
    return response;
  }

  private async queueTrackRich(
    track: SpotifyTrack,
    context: CommandContext,
  ): Promise<Extract<JukeboxReply, { kind: "queued" }>> {
    this.assertTrackNotBlocked(track);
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
    const recordResult = await this.ledger.record(
      context.userId,
      context.userName,
      track,
      this.now(),
      context.conversationId,
    );
    const estimate = await this.getQueueEstimateDetails(track);
    const persisted = recordResult?.persisted !== false;

    const lines = [
      "✅ 已加入播放队列",
      `🎵 ${trackLabel(track)}`,
      `💿 ${track.album?.name ?? "未知专辑"} · ${formatDuration(track.duration_ms)}`,
      `🔈 ${device.name}`,
      estimate.text,
    ];
    if (track.catalog_source) {
      lines.splice(
        3,
        0,
        `🔗 来源：${providerLabel(track.catalog_source.provider)}（已匹配到 Spotify）`,
      );
    }
    if (!persisted) {
      lines.push("⚠️ 已入队，但本地点歌记录暂未保存，请勿重复提交。管理员请检查 data 目录。");
    }
    return {
      kind: "queued",
      text: lines.join("\n"),
      track,
      deviceName: device.name,
      queueEstimate: estimate.text,
      position: estimate.position,
      estimatedWaitMs: estimate.estimatedWaitMs,
      alreadyQueued: false,
      requestedByName: context.userName || undefined,
      persisted,
    };
  }

  private async getQueueEstimateDetails(track: SpotifyTrack): Promise<{
    text: string;
    position: number | null;
    estimatedWaitMs: number | null;
  }> {
    try {
      const [playback, queue] = await Promise.all([
        this.spotify.getPlaybackState(),
        this.spotify.getQueue(),
      ]);
      return buildQueueEstimate(track, playback, queue);
    } catch {
      // SpotifyClient owns structured failure logging; avoid duplicating errors here.
      return {
        text: "ℹ️ 排队信息暂不可用。",
        position: null,
        estimatedWaitMs: null,
      };
    }
  }

  private async findExistingQueuedTrack(
    track: SpotifyTrack,
  ): Promise<Extract<JukeboxReply, { kind: "queued" }> | null> {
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
      const estimateLine = `⏳ 当前第 ${target.position} 首，${wait}`;
      return {
        kind: "queued",
        text: [
          `ℹ️ “${track.name}”已经在队列中，由 ${attribution.requestedByName} 点播。`,
          estimateLine,
        ].join("\n"),
        track,
        deviceName: playback?.device?.name ?? null,
        queueEstimate: estimateLine,
        position: target.position,
        estimatedWaitMs: target.estimatedWaitMs,
        alreadyQueued: true,
        requestedByName: attribution.requestedByName,
        persisted: true,
      };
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

  private currentSkipVoteCount(item: SpotifyPlayableItem | null | undefined): number {
    if (!this.skipVoteState) return 0;
    const trackKey = item?.uri ?? item?.id ?? "__active__";
    return this.skipVoteState.trackKey === trackKey ? this.skipVoteState.voters.size : 0;
  }

  private async currentSongRich(isAdmin = false): Promise<Extract<JukeboxReply, { kind: "current" }>> {
    const playback = await this.spotify.getPlaybackState();
    const skipVoteThreshold = Math.max(1, this.config.policy.skipVoteThreshold ?? 1);
    if (!playback?.item) {
      return {
        kind: "current",
        playback: playback ?? null,
        requestedByName: null,
        isAdmin,
        skipVoteThreshold,
        currentSkipVotes: 0,
        text: "当前没有检测到正在播放的曲目。",
      };
    }

    const status = playback.is_playing ? "▶️ 正在播放" : "⏸️ 已暂停";
    const progress = `${formatDuration(playback.progress_ms ?? 0)} / ${formatDuration(playback.item.duration_ms)}`;
    const requestedByName =
      this.ledger.matchTrackRequest?.(playback.item, this.now())?.requestedByName ?? null;
    const lines = [
      status,
      `🎵 ${trackLabel(playback.item)}`,
      `⏱️ ${progress}`,
      `🔈 ${playback.device?.name ?? "未知设备"}`,
    ];
    if (requestedByName) {
      lines.push(`🙋 点歌人：${requestedByName}`);
    }
    return {
      kind: "current",
      playback,
      requestedByName,
      isAdmin,
      skipVoteThreshold,
      currentSkipVotes: this.currentSkipVoteCount(playback.item),
      text: lines.join("\n"),
    };
  }

  private async queueRich(): Promise<Extract<JukeboxReply, { kind: "queue" }>> {
    const now = this.now();
    const [queue, playback] = await Promise.all([
      this.spotify.getQueue(),
      this.spotify.getPlaybackState().catch(() => undefined),
    ]);
    const projection = projectQueueItems(queue.queue, playbackRemainingMs(playback));
    const attributions = this.ledger.matchQueueRequests(queue.queue, now);
    const currentlyPlayingRequestedByName = queue.currently_playing
      ? this.ledger.matchTrackRequest?.(queue.currently_playing, now)?.requestedByName ?? null
      : null;
    const upcomingProjection = projection.items.slice(0, 8);
    const upcoming: QueueCardEntry[] = upcomingProjection.map((entry) => ({
      position: entry.position,
      item: entry.item,
      requestedByName: attributions[entry.index]?.requestedByName ?? null,
      estimatedWaitMs: entry.estimatedWaitMs,
    }));
    const currentLine = queue.currently_playing
      ? `正在播放：${trackLabel(queue.currently_playing)}${currentlyPlayingRequestedByName ? ` · 由 ${currentlyPlayingRequestedByName} 点` : ""}`
      : "当前没有播放曲目";
    const lines = [
      currentLine,
      "",
      "接下来：",
    ];

    if (upcoming.length === 0) lines.push("（队列为空）");
    else upcoming.forEach((entry) => {
      const details = [
        entry.requestedByName ? `由 ${entry.requestedByName} 点` : null,
        entry.estimatedWaitMs === null ? null : `${formatRelativeWait(entry.estimatedWaitMs)}后`,
      ].filter((value): value is string => Boolean(value));
      const suffix = details.length > 0 ? ` · ${details.join(" · ")}` : "";
      lines.push(`${entry.position}. ${trackLabel(entry.item)}${suffix}`);
    });
    if (projection.items.length > upcoming.length) {
      lines.push(`…另有 ${projection.items.length - upcoming.length} 首`);
    }
    return {
      kind: "queue",
      text: lines.join("\n"),
      currentlyPlaying: queue.currently_playing ?? null,
      currentlyPlayingRequestedByName,
      upcoming,
      totalUpcoming: projection.items.length,
      skipVoteThreshold: Math.max(1, this.config.policy.skipVoteThreshold ?? 1),
      currentSkipVotes: this.currentSkipVoteCount(queue.currently_playing ?? playback?.item),
    };
  }

  private async radioRich(): Promise<Extract<JukeboxReply, { kind: "radio" }>> {
    const now = this.now();
    const [playbackResult, queueResult] = await Promise.allSettled([
      this.spotify.getPlaybackState(),
      this.spotify.getQueue(),
    ]);
    const playback = playbackResult.status === "fulfilled" ? (playbackResult.value ?? null) : null;
    const queue = queueResult.status === "fulfilled"
      ? queueResult.value
      : { currently_playing: playback?.item ?? null, queue: [] };
    const projection = projectQueueItems(queue.queue, playbackRemainingMs(playback ?? undefined));
    const attributions = this.ledger.matchQueueRequests(queue.queue, now);
    const activeItem = playback?.item ?? queue.currently_playing ?? null;
    const currentlyPlayingRequestedByName = activeItem
      ? this.ledger.matchTrackRequest?.(activeItem, now)?.requestedByName ?? null
      : null;
    const upcoming: QueueCardEntry[] = projection.items.slice(0, 5).map((entry) => ({
      position: entry.position,
      item: entry.item,
      requestedByName: attributions[entry.index]?.requestedByName ?? null,
      estimatedWaitMs: entry.estimatedWaitMs,
    }));
    const lines = [
      "📻 办公唱机 · 实时电台面板",
      activeItem
        ? `${playback?.is_playing ? "▶️ 正在播放" : "⏸️ 已暂停"}：${trackLabel(activeItem)}${currentlyPlayingRequestedByName ? ` · 由 ${currentlyPlayingRequestedByName} 点` : ""}`
        : "当前没有正在播放的曲目",
    ];
    if (upcoming.length > 0) {
      lines.push("", "接下来排队：");
      upcoming.forEach((entry) => {
        lines.push(`${entry.position}. ${trackLabel(entry.item)}`);
      });
    }
    return {
      kind: "radio",
      text: lines.join("\n"),
      playback,
      currentlyPlayingRequestedByName,
      upcoming,
      totalUpcoming: projection.items.length,
      skipVoteThreshold: Math.max(1, this.config.policy.skipVoteThreshold ?? 1),
      currentSkipVotes: this.currentSkipVoteCount(activeItem),
    };
  }

  private async lyricsRich(): Promise<Extract<JukeboxReply, { kind: "lyrics" }>> {
    const playback = await this.spotify.getPlaybackState();
    const item = playback?.item ?? null;
    if (!item) {
      return {
        kind: "lyrics",
        text: "当前没有正在播放的曲目，无法查询歌词。",
        trackName: null,
        artistName: null,
        progressMs: null,
        durationMs: null,
        found: false,
        synced: false,
        lines: [],
        plainLyrics: null,
      };
    }
    const artistName = "artists" in item
      ? formatChineseArtistsList(item.artists)
      : (item.show?.name ?? "");
    const rawArtistName = "artists" in item
      ? item.artists.map((artist) => artist.name).join(" ")
      : (item.show?.name ?? "");
    if (!this.lyricsService) {
      return {
        kind: "lyrics",
        text: `🎤 ${item.name} — ${artistName}\n当前运行环境未启用歌词服务。`,
        trackName: item.name,
        artistName,
        progressMs: playback?.progress_ms ?? null,
        durationMs: item.duration_ms ?? null,
        found: false,
        synced: false,
        lines: [],
        plainLyrics: null,
      };
    }
    const result = await this.lyricsService.lookup({
      trackName: item.name,
      artistName: rawArtistName || artistName,
      durationMs: item.duration_ms,
    });
    if (!result.found) {
      return {
        kind: "lyrics",
        text: `🎤 ${item.name} — ${artistName}\n暂未找到这首歌的公开歌词。`,
        trackName: item.name,
        artistName,
        progressMs: playback?.progress_ms ?? null,
        durationMs: item.duration_ms ?? null,
        found: false,
        synced: false,
        lines: [],
        plainLyrics: null,
      };
    }
    const previewLines = result.synced && result.lines.length > 0
      ? result.lines.slice(0, 12).map((line) => line.text)
      : (result.plainLyrics ?? "").split(/\r?\n/).filter((line) => line.trim()).slice(0, 12);
    return {
      kind: "lyrics",
      text: [`🎤 ${item.name} — ${artistName}`, "", ...previewLines].join("\n"),
      trackName: item.name,
      artistName,
      progressMs: playback?.progress_ms ?? null,
      durationMs: item.duration_ms ?? null,
      found: true,
      synced: result.synced,
      lines: result.lines,
      plainLyrics: result.plainLyrics,
    };
  }

  private async automationRich(
    isAdmin: boolean,
  ): Promise<Extract<JukeboxReply, { kind: "automation" }>> {
    if (!this.automationStore) {
      throw new UserVisibleError("当前运行环境暂未启用办公自动化功能。", "AUTOMATION_UNAVAILABLE");
    }
    const settings = await this.automationStore.getSettings();
    const autoPauseSkippedToday = this.automationRunner?.isTodayAutoPauseSkipped() ?? false;
    const lines = [
      "⏰ 办公自动化状态",
      `• 歌荒自动续播（Auto-DJ）：${settings.autoDjEnabled ? `开启（${settings.autoDjMood}）` : "关闭"}`,
      `• 午休静音时段：${settings.quietHoursEnabled ? `开启（${settings.quietStart}–${settings.quietEnd}，音量 ${settings.quietVolume}%）` : "关闭"}`,
      `• 下班定时暂停：${settings.autoPauseEnabled ? `开启（${settings.autoPauseTime}${autoPauseSkippedToday ? " · 今晚加班已跳过" : ""}）` : "关闭"}`,
    ];
    return {
      kind: "automation",
      text: lines.join("\n"),
      settings,
      autoPauseSkippedToday,
      isAdmin,
    };
  }

  private async mineRich(
    context: CommandContext,
  ): Promise<Extract<JukeboxReply, { kind: "mine" }>> {
    const now = this.now();
    const summary = this.ledger.getUserSummary(context.userId, now);
    const lines = ["🎧 我的点歌", "", "最近点过："];
    if (summary.recentRequests.length === 0) {
      lines.push("（暂无记录）", "", "排队中：暂无可匹配的点歌。");
      return {
        kind: "mine",
        text: lines.join("\n"),
        userName: context.userName.trim(),
        recentRequests: [],
        queuedMatches: [],
        queueUnavailable: false,
      };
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
      return {
        kind: "mine",
        text: lines.join("\n"),
        userName: context.userName.trim(),
        recentRequests: summary.recentRequests,
        queuedMatches: [],
        queueUnavailable: true,
      };
    }

    const queue = queueResult.value;
    const playback = playbackResult.status === "fulfilled" ? playbackResult.value : undefined;
    const projection = projectQueueItems(queue.queue, playbackRemainingMs(playback));
    const matches = this.ledger.findUserQueueRequests(context.userId, queue.queue, now);
    const queuedMatches: MineQueuedEntry[] = [];
    matches.forEach((match) => {
      const projected = projection.items[match.position - 1];
      if (!projected) return;
      queuedMatches.push({
        position: projected.position,
        item: projected.item,
        estimatedWaitMs: projected.estimatedWaitMs,
      });
      const wait = projected.estimatedWaitMs === null
        ? "等待时间暂不可用"
        : `${formatRelativeWait(projected.estimatedWaitMs)}后`;
      lines.push(
        `第 ${projected.position} 首 · ${trackLabel(projected.item)} · ${wait}`,
      );
    });
    if (queuedMatches.length === 0) lines.push("暂无可可靠匹配的点歌。");
    return {
      kind: "mine",
      text: lines.join("\n"),
      userName: context.userName.trim(),
      recentRequests: summary.recentRequests,
      queuedMatches,
      queueUnavailable: false,
    };
  }

  private leaderboardRich(
    period: import("./control-api.js").LeaderboardPeriod = "all",
  ): Extract<JukeboxReply, { kind: "leaderboard" }> {
    const board = this.ledger.getLeaderboard?.(5, this.now(), period) ?? {
      period,
      sinceAt: null,
      totalRequests: 0,
      topTracks: [],
      topRequesters: [],
    };
    const effectivePeriod = board.period ?? period;
    const sinceAt = board.sinceAt ?? null;
    const periodLabel = leaderboardPeriodLabel(effectivePeriod);
    const sinceSuffix = effectivePeriod === "all" && sinceAt !== null
      ? ` · 自 ${formatLocalDate(sinceAt)} 起`
      : "";
    const lines = [`🏆 办公室点歌榜（${periodLabel}${sinceSuffix}）`];
    if (board.totalRequests === 0) {
      lines.push("", "暂无点歌记录，快 @机器人 点第一首歌吧！");
    } else {
      lines.push(`共点歌 ${board.totalRequests} 次`, "", "🔥 热门曲目：");
      board.topTracks.forEach((entry, index) => {
        lines.push(`${index + 1}. ${entry.trackName} — ${formatChineseArtistsList(entry.artists)}（${entry.count} 次）`);
      });
      if (board.topRequesters.length > 0) {
        lines.push("", "🌟 点歌达人：");
        board.topRequesters.forEach((entry, index) => {
          lines.push(`${index + 1}. ${entry.requestedByName}（${entry.count} 首）`);
        });
      }
    }
    return {
      kind: "leaderboard",
      text: lines.join("\n"),
      period: effectivePeriod,
      sinceAt,
      totalRequests: board.totalRequests,
      topTracks: board.topTracks.map(({ trackUri, trackName, artists, count }) => ({
        trackUri,
        trackName,
        artists,
        count,
      })),
      topRequesters: board.topRequesters,
    };
  }

  private async randomPickRich(
    context: CommandContext,
  ): Promise<Extract<JukeboxReply, { kind: "queued" }>> {
    const now = this.now();
    const history = this.ledger.getRecentHistory?.(50, now) ?? [];
    const uniqueUris: string[] = [];
    const seen = new Set<string>();
    for (const entry of history) {
      if (!entry.trackUri || seen.has(entry.trackUri)) continue;
      seen.add(entry.trackUri);
      uniqueUris.push(entry.trackUri);
    }
    if (uniqueUris.length === 0) {
      throw new UserVisibleError(
        "最近 24 小时还没有历史点歌记录，先发一首歌名点播吧！",
        "RANDOM_POOL_EMPTY",
      );
    }

    const activeUris = new Set<string>();
    try {
      const queue = await this.spotify.getQueue();
      if (queue.currently_playing?.uri) activeUris.add(queue.currently_playing.uri);
      for (const item of queue.queue) {
        if (item.uri) activeUris.add(item.uri);
      }
    } catch {
      // Queue lookup is best-effort for avoiding immediate repeats.
    }

    const preferred = uniqueUris.filter((uri) => !activeUris.has(uri));
    const pool = preferred.length > 0 ? preferred : uniqueUris;
    // Fisher-Yates shuffle on a small copy so we can skip tracks in duplicate cooldown.
    const candidates = [...pool];
    for (let i = candidates.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = candidates[i]!;
      candidates[i] = candidates[j]!;
      candidates[j] = tmp;
    }

    let lastDuplicateError: UserVisibleError | undefined;
    for (const uri of candidates) {
      try {
        const track = await this.catalog.resolveTrack(uri, this.config.policy.allowExplicit);
        return await this.queueTrackRich(track, context);
      } catch (error) {
        if (
          error instanceof UserVisibleError
          && (error.code === "DUPLICATE_TRACK" || error.code === "TRACK_BLOCKED")
        ) {
          lastDuplicateError = error;
          continue;
        }
        throw error;
      }
    }

    throw lastDuplicateError ?? new UserVisibleError(
      "历史歌单里的歌最近刚播过，直接发歌名点一首新歌吧！",
      "RANDOM_POOL_EXHAUSTED",
    );
  }

  private async queuePlaylistRich(
    rawQuery: string,
    context: CommandContext,
    batchSize = 3,
  ): Promise<Extract<JukeboxReply, { kind: "batch_queued" }>> {
    const query = rawQuery.trim();
    const playlistId = parseSpotifyPlaylistReference(query);
    let sourceTitle: string;
    let pool: SpotifyTrack[];

    if (playlistId) {
      if (!this.spotify.getPlaylistTracks) {
        throw new UserVisibleError("当前运行环境暂不支持解析 Spotify 歌单。", "PLAYLIST_UNSUPPORTED");
      }
      const playlist = await this.spotify.getPlaylistTracks(
        playlistId,
        this.config.policy.allowExplicit,
        50,
      );
      sourceTitle = playlist.name;
      pool = playlist.tracks;
    } else {
      const preset = MOOD_PLAYLIST_PRESETS[query.toLowerCase()];
      sourceTitle = preset?.label ?? `「${query}」场景歌单`;
      if (preset?.searchQueries && preset.searchQueries.length > 0) {
        const pickedQueries = shuffleCopy(preset.searchQueries).slice(0, Math.max(batchSize, 3));
        const settled = await Promise.allSettled(
          pickedQueries.map((itemQuery) =>
            this.catalog.searchTracks(itemQuery, this.config.policy.allowExplicit, 6),
          ),
        );
        const merged = new Map<string, SpotifyTrack>();
        for (const result of settled) {
          if (result.status !== "fulfilled") continue;
          for (const track of result.value) {
            if (!merged.has(track.uri)) merged.set(track.uri, track);
          }
        }
        pool = [...merged.values()];
        if (pool.length === 0) {
          pool = await this.catalog.searchTracks(
            preset.searchQuery,
            this.config.policy.allowExplicit,
            10,
          );
        }
      } else {
        const searchQuery = preset?.searchQuery ?? query;
        pool = await this.catalog.searchTracks(
          searchQuery,
          this.config.policy.allowExplicit,
          10,
        );
      }
    }

    const filteredPool = pool.filter(
      (track) => track.duration_ms >= 60_000 && track.duration_ms <= 10 * 60_000,
    );
    const effectivePool = filteredPool.length >= batchSize ? filteredPool : pool;
    const candidates = shuffleCopy(effectivePool);

    const queuedTracks: SpotifyTrack[] = [];
    const queuedPrimaryArtists = new Set<string>();
    const deferredSameArtist: SpotifyTrack[] = [];
    let skippedCount = 0;
    let deviceName: string | null = null;

    const tryQueueTrack = async (track: SpotifyTrack, requireDistinctArtist: boolean): Promise<void> => {
      if (queuedTracks.length >= batchSize) return;
      const artistKey = primaryArtistKey(track);
      if (requireDistinctArtist && artistKey && queuedPrimaryArtists.has(artistKey)) {
        deferredSameArtist.push(track);
        return;
      }
      try {
        this.assertTrackNotBlocked(track);
        this.ledger.assertTrackNotDuplicate(track, this.now());
      } catch (error) {
        if (
          error instanceof UserVisibleError
          && (error.code === "DUPLICATE_TRACK" || error.code === "TRACK_BLOCKED")
        ) {
          skippedCount += 1;
          return;
        }
        throw error;
      }
      const device = await this.spotify.addToQueue(track);
      deviceName = device.name;
      await this.ledger.record(
        context.userId,
        context.userName,
        track,
        this.now(),
        context.conversationId,
      );
      queuedTracks.push(track);
      if (artistKey) queuedPrimaryArtists.add(artistKey);
    };

    // Pass 1: maximize artist diversity so a 3-track batch does not cluster on one singer.
    for (const track of candidates) {
      if (queuedTracks.length >= batchSize) break;
      await tryQueueTrack(track, true);
    }
    // Pass 2: fill remaining slots only if distinct artists were exhausted.
    for (const track of deferredSameArtist) {
      if (queuedTracks.length >= batchSize) break;
      await tryQueueTrack(track, false);
    }

    if (queuedTracks.length === 0) {
      throw new UserVisibleError(
        `“${sourceTitle}”里的曲目最近都已点过，请换个歌单或关键词再试。`,
        "PLAYLIST_ALL_DUPLICATE",
      );
    }

    const lines = [
      `✅ 已从 ${sourceTitle} 批量加入 ${queuedTracks.length} 首歌`,
      ...queuedTracks.map((track, idx) => `${idx + 1}. ${trackLabel(track)}`),
    ];
    if (deviceName) lines.push(`🔈 ${deviceName}`);
    if (context.userName.trim()) lines.push(`🙋 点歌人：${context.userName.trim()}`);
    if (skippedCount > 0) lines.push(`ℹ️ 已自动跳过 ${skippedCount} 首近期点过的曲目。`);

    return {
      kind: "batch_queued",
      text: lines.join("\n"),
      sourceTitle,
      tracks: queuedTracks,
      skippedCount,
      deviceName,
      requestedByName: context.userName.trim() || undefined,
    };
  }

  private async devicesRich(isAdmin: boolean): Promise<Extract<JukeboxReply, { kind: "devices" }>> {
    const devices = await this.spotify.getDevices();
    const text = devices.length === 0
      ? "没有发现 Spotify 设备。请打开公司电脑上的 Spotify，并先手动播放一次。"
      : [
          "Spotify 设备：",
          ...devices.map((device) => {
            const active = device.is_active ? "🟢" : "⚪";
            const restricted = device.is_restricted ? "（不可控制）" : "";
            const volume = device.volume_percent === null ? "音量未知" : `音量 ${device.volume_percent}%`;
            return `${active} ${device.name} · ${device.type} · ${volume}${restricted}`;
          }),
        ].join("\n");
    return {
      kind: "devices",
      text,
      devices,
      isAdmin,
    };
  }

  private async switchDeviceByQueryRich(
    query: string,
    context: CommandContext,
  ): Promise<JukeboxReply> {
    this.assertAdmin(this.isAdminContext(context));
    if (!this.spotify.selectDevice) {
      throw new UserVisibleError("当前运行环境暂不支持远程切换播放设备。", "DEVICE_SWITCH_UNSUPPORTED");
    }
    const devices = await this.spotify.getDevices();
    const normalized = query.trim().toLowerCase();
    const exact = devices.find(
      (device) => device.id?.toLowerCase() === normalized || device.name.trim().toLowerCase() === normalized,
    );
    const partial = exact ?? devices.find((device) => device.name.toLowerCase().includes(normalized));
    if (!partial?.id) {
      throw new UserVisibleError(
        `没有找到名称包含“${query}”的 Spotify 设备，可先发送「设备」查看可用列表。`,
        "DEVICE_NOT_FOUND",
      );
    }
    const selected = await this.spotify.selectDevice(partial.id, false);
    return {
      kind: "text",
      text: `🔈 已将播放设备切换为「${selected.name}」。`,
    };
  }

  private statusRich(): Extract<JukeboxReply, { kind: "status" }> {
    const now = this.now();
    const sync = this.spotify.getSyncState();
    const activeChat = this.getChatState?.();
    const bot = activeChat?.state ?? this.getDingTalkState?.();
    const platformLabel = activeChat?.platform === "feishu"
      ? "飞书"
      : activeChat?.platform === "wecom"
        ? "企业微信"
        : "钉钉";
    const syncLabel = {
      fresh: "已同步",
      stale: "等待刷新",
      rate_limited: "Spotify 限流中",
      offline: "Spotify 暂不可达",
    }[sync.status];
    const lastSyncText = sync.lastSuccessfulAt
      ? formatStatusAge(sync.lastSuccessfulAt, now)
      : "暂无成功记录";
    const nextRetryOrCheckText = sync.nextRetryAt
      ? `下次 API 重试：${formatStatusCountdown(sync.nextRetryAt, now)}`
      : sync.nextCheckAt
        ? `下次连通检查：${formatStatusCountdown(sync.nextCheckAt, now)}`
        : null;
    const lines = ["📡 运行状态", `Spotify：${syncLabel}`, `最后同步：${lastSyncText}`];
    if (nextRetryOrCheckText) {
      lines.push(nextRetryOrCheckText);
    }

    let botConnected = false;
    let botReconnecting = false;
    let botStatusLabel = "状态暂不可用";
    let queuedMessages = 0;
    let droppedMessages = 0;
    if (!bot) {
      lines.push("聊天机器人：状态暂不可用");
    } else {
      botConnected = bot.connected;
      botReconnecting = bot.reconnecting;
      queuedMessages = bot.queuedMessages;
      droppedMessages = bot.droppedMessages;
      botStatusLabel = bot.connected
        ? (bot.reconnecting ? "重连中" : "已连接")
        : bot.reconnecting ? "重连中" : "未连接";
      lines.push(`${platformLabel}：${botStatusLabel} · 积压 ${bot.queuedMessages} · 已丢弃 ${bot.droppedMessages}`);
    }
    return {
      kind: "status",
      text: lines.join("\n"),
      spotifySyncStatus: sync.status,
      spotifySyncLabel: syncLabel,
      lastSyncText,
      nextRetryOrCheckText,
      platformLabel,
      botConnected,
      botReconnecting,
      botStatusLabel,
      queuedMessages,
      droppedMessages,
      skipVoteThreshold: Math.max(1, this.config.policy.skipVoteThreshold ?? 1),
      skipCooldownSeconds: this.config.policy.skipCooldownSeconds ?? 0,
      duplicateWindowMinutes: this.config.policy.duplicateWindowMinutes,
    };
  }

  private cancelSelectionRich(
    context: CommandContext,
  ): Extract<JukeboxReply, { kind: "cancelled" }> {
    const cancelled = this.searches.cancel(context);
    return {
      kind: "cancelled",
      cancelled,
      text: cancelled
        ? "✅ 已取消本次候选选择。"
        : "当前没有待选择的搜索结果。",
    };
  }

  private isAdminContext(context: CommandContext): boolean {
    const adminUserIds = context.platform === "feishu"
      ? this.config.feishu?.adminUserIds
      : context.platform === "wecom"
        ? this.config.wecom?.adminUserIds
        : this.config.dingtalk.adminUserIds;
    return Boolean(context.isLocalAdmin || adminUserIds?.has(context.userId));
  }

  private assertTrackNotBlocked(track: SpotifyTrack): void {
    const terms = this.getBlockedTerms?.();
    if (!terms || terms.length === 0) return;
    const matched = matchBlockedTerm(track, terms);
    if (!matched) return;
    throw new UserVisibleError(
      `《${track.name}》命中办公室禁播黑名单（${matched}），无法加入播放队列。`,
      "TRACK_BLOCKED",
    );
  }

  private assertAdmin(isAdmin: boolean): void {
    if (!isAdmin) {
      throw new UserVisibleError("这个播放器控制命令仅管理员可用。", "ADMIN_ONLY");
    }
  }
}

export interface MoodPlaylistPreset {
  label: string;
  searchQuery: string;
  /** Pool of varied queries sampled per batch to keep tracks fresh and artist-diverse. */
  searchQueries: readonly string[];
}

export const MOOD_PLAYLIST_PRESETS: Readonly<Record<string, MoodPlaylistPreset>> = {
  轻音乐: {
    label: "轻音乐场景",
    searchQuery: "Joe Hisaishi Ryuichi Sakamoto instrumental",
    searchQueries: [
      "Joe Hisaishi piano",
      "Ryuichi Sakamoto piano",
      "Yiruma piano",
      "Ludovico Einaudi",
      "Bandari instrumental",
      "Olafur Arnalds",
      "Max Richter piano",
      "Secret Garden instrumental",
      "林海 鋼琴 純音樂",
      "Studio Ghibli piano instrumental",
      "Kotaro Oshio acoustic guitar",
      "Nujabes instrumental",
    ],
  },
  纯音乐: {
    label: "纯音乐场景",
    searchQuery: "piano acoustic cello instrumental",
    searchQueries: [
      "Ludovico Einaudi solo piano",
      "Yiruma river flows in you",
      "Richard Clayderman piano",
      "Kotaro Oshio fingerstyle guitar",
      "Sungha Jung acoustic guitar",
      "Tommy Emmanuel acoustic",
      "Yo-Yo Ma cello",
      "2CELLOS instrumental",
      "Joe Hisaishi orchestral",
      "Ryuichi Sakamoto instrumental",
      "林海 琵琶語 純音樂",
      "Secret Garden violin piano",
    ],
  },
  lofi: {
    label: "Lo-Fi 专注场景",
    searchQuery: "lofi hip hop beats chill",
    searchQueries: [
      "Nujabes lofi beats",
      "Uyama Hiroto instrumental",
      "J Dilla instrumental beats",
      "Jinsang lofi",
      "Idealism lofi chill",
      "Kupla lofi beats",
      "eevee lofi chill",
      "Lofi Girl chill beats",
      "Tokyo lofi jazzhop",
      "rainy day lofi instrumental",
      "chillhop beats instrumental",
      "jazzhop study beats",
    ],
  },
  午休歌单: {
    label: "午休放松歌单",
    searchQuery: "acoustic soft relaxing afternoon",
    searchQueries: [
      "Norah Jones acoustic",
      "Jack Johnson chill",
      "Laufey acoustic",
      "Bruno Major soft",
      "Cigarettes After Sex",
      "Honne warm on a cold night",
      "FKJ chill",
      "Cheer Chen 陳綺貞",
      "Joanna Wang 王若琳",
      "Khalil Fong 方大同 慢歌",
      "Mao Buyi 毛不易",
      "Waa Wei 魏如萱",
    ],
  },
  专注歌单: {
    label: "深度专注歌单",
    searchQuery: "deep focus ambient instrumental",
    searchQueries: [
      "Nils Frahm piano",
      "Olafur Arnalds ambient",
      "Brian Eno ambient",
      "Tycho instrumental",
      "Bonobo instrumental",
      "Explosions in the Sky",
      "Hans Zimmer ambient score",
      "Max Richter focus",
      "Ludovico Einaudi focus",
      "Kiasmos ambient",
      "Hammock ambient instrumental",
      "Ryuichi Sakamoto ambient",
    ],
  },
  工作歌单: {
    label: "办公节奏歌单",
    searchQuery: "chill beats work office",
    searchQueries: [
      "Tom Misch groovy",
      "Parcels indie groove",
      "Honne chill pop",
      "FKJ french kiwi juice",
      "Khruangbin groove",
      "PREP city pop",
      "Men I Trust indie",
      "Sunset Rollercoaster 落日飛車",
      "Accusefive 告五人",
      "Fujii Kaze 藤井風",
      "Khalil Fong 方大同 R&B",
      "David Tao 陶喆 R&B",
    ],
  },
  提神歌单: {
    label: "午后提神歌单",
    searchQuery: "upbeat pop dance energy",
    searchQueries: [
      "Dua Lipa upbeat pop",
      "Bruno Mars funk pop",
      "The Weeknd upbeat",
      "Daft Punk funk",
      "Coldplay upbeat",
      "Maroon 5 pop",
      "OneRepublic upbeat",
      "YOASOBI J-pop",
      "Official HIGE DANdism",
      "Mayday 五月天 快歌",
      "Jolin Tsai 蔡依林 舞曲",
      "JJ Lin 林俊傑 輕快",
      "Accusefive 告五人 輕快",
      "Kenshi Yonezu 米津玄師",
    ],
  },
  下班歌单: {
    label: "下班舒缓歌单",
    searchQuery: "city pop chill evening groove",
    searchQueries: [
      "Tatsuro Yamashita city pop",
      "Mariya Takeuchi city pop",
      "Miki Matsubara stay with me",
      "Sunset Rollercoaster 落日飛車",
      "9m88 city pop",
      "Fujii Kaze 藤井風",
      "Khalil Fong 方大同",
      "Tia Ray 袁婭維 R&B",
      "John Mayer chill",
      "Daniel Caesar R&B",
      "Bruno Major evening",
      "Kenshi Yonezu 米津玄師 抒情",
    ],
  },
  华语经典: {
    label: "华语经典歌单",
    searchQuery: "華語經典 懷舊金曲",
    searchQueries: [
      "Eason Chan 經典",
      "JJ Lin 林俊傑",
      "Stefanie Sun 孫燕姿",
      "Faye Wong 王菲",
      "Mayday 五月天",
      "David Tao 陶喆",
      "Leehom Wang 王力宏",
      "Jolin Tsai 蔡依林",
      "Jacky Cheung 張學友",
      "Fish Leong 梁靜茹",
      "G.E.M. 鄧紫棋",
      "Ronghao Li 李榮浩",
      "A-Mei 張惠妹",
      "Karen Mok 莫文蔚",
      "Yoga Lin 林宥嘉",
      "Hins Cheung 張敬軒",
      "Steve Chou 周傳雄",
      "Vae Xu 許嵩",
      "Beyond 粵語經典",
      "Jay Chou 周杰倫",
    ],
  },
  爵士歌单: {
    label: "爵士咖啡馆歌单",
    searchQuery: "smooth jazz cafe lounge",
    searchQueries: [
      "Bill Evans piano jazz",
      "Chet Baker cool jazz",
      "Miles Davis cool jazz",
      "Stan Getz bossa nova",
      "Laufey jazz",
      "Norah Jones jazz",
      "Joanna Wang 王若琳 jazz",
      "Robert Glasper jazz",
      "Ryo Fukui jazz piano",
      "Hiromi jazz piano",
      "Ella Fitzgerald jazz",
      "Frank Sinatra jazz classics",
    ],
  },
  咖啡馆: {
    label: "咖啡馆氛围歌单",
    searchQuery: "coffee shop jazz acoustic",
    searchQueries: [
      "Lisa Ono 小野麗莎 bossa nova",
      "Joao Gilberto bossa nova",
      "Norah Jones coffee shop",
      "Laufey coffee shop",
      "Joanna Wang 王若琳",
      "Cheer Chen 陳綺貞",
      "Crowd Lu 盧廣仲",
      "Khalil Fong 方大同 acoustic",
      "Corinne Bailey Rae",
      "John Mayer acoustic",
      "Jason Mraz acoustic",
      "IU acoustic ballad",
    ],
  },
};

function shuffleCopy<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

function primaryArtistKey(track: SpotifyTrack): string {
  const primary = track.artists[0];
  if (!primary) return "";
  const normalized = formatChineseArtistsList([primary]).trim().toLowerCase();
  if (normalized) return `name:${normalized}`;
  if (primary.id?.trim()) return `id:${primary.id.trim().toLowerCase()}`;
  return "";
}

function buildQueueEstimate(
  requestedTrack: SpotifyTrack,
  playback: SpotifyPlaybackState | undefined,
  queue: SpotifyQueue,
): { text: string; position: number | null; estimatedWaitMs: number | null } {
  const projection = projectQueueItems(queue.queue, playbackRemainingMs(playback));
  const target = findUniqueQueueItem(
    projection,
    (item) => sameSpotifyItem(item, requestedTrack),
  );
  if (!target) {
    return {
      text: "ℹ️ 排队信息暂不可用。",
      position: null,
      estimatedWaitMs: null,
    };
  }
  const waitingMilliseconds = target.estimatedWaitMs;
  if (waitingMilliseconds === null) {
    return {
      text: `⏳ 预计第 ${target.position} 首轮到，等待时间暂不可用。`,
      position: target.position,
      estimatedWaitMs: null,
    };
  }

  const waitingTime = waitingMilliseconds < 60_000
    ? "不到 1 分钟"
    : `约 ${Math.ceil(waitingMilliseconds / 60_000)} 分钟`;
  return {
    text: `⏳ 预计第 ${target.position} 首轮到，${waitingTime}后播放。`,
    position: target.position,
    estimatedWaitMs: waitingMilliseconds,
  };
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
    const artists = formatChineseArtistsList(track.artists);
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
  return `${record.trackName} — ${formatChineseArtistsList(record.artists)}`;
}

function leaderboardPeriodLabel(
  period: import("./control-api.js").LeaderboardPeriod,
): string {
  switch (period) {
    case "today":
      return "今日";
    case "7d":
      return "近 7 天";
    case "30d":
      return "近 30 天";
    case "all":
    default:
      return "持续累计总榜";
  }
}

function formatLocalDate(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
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
    const artists = formatChineseArtistsList(item.artists);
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

export function matchBlockedTerm(
  track: SpotifyTrack,
  blockedTerms: readonly string[],
): string | null {
  if (blockedTerms.length === 0) return null;
  const rawTrackName = track.name.toLowerCase();
  const simplifiedTrackName = toSimplifiedChinese(track.name).toLowerCase();
  const rawArtists = track.artists.map((artist) => artist.name.toLowerCase());
  const simplifiedArtists = formatChineseArtistsList(track.artists).toLowerCase();
  const uriLower = track.uri.toLowerCase();
  const idLower = track.id.toLowerCase();

  for (const rawTerm of blockedTerms) {
    const trimmed = rawTerm.trim();
    if (!trimmed) continue;
    const termLower = trimmed.toLowerCase();
    const termSimplified = toSimplifiedChinese(trimmed).toLowerCase();

    if (termLower.startsWith("spotify:track:")) {
      if (uriLower === termLower) return trimmed;
      continue;
    }
    if (uriLower === termLower || idLower === termLower) {
      return trimmed;
    }
    if (
      rawTrackName.includes(termLower)
      || simplifiedTrackName.includes(termSimplified)
      || simplifiedArtists.includes(termSimplified)
      || rawArtists.some((artist) => artist.includes(termLower))
    ) {
      return trimmed;
    }
  }
  return null;
}
