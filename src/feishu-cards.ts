import { formatChineseArtistsList } from "./chinese-music-matching.js";
import type { JukeboxReply } from "./jukebox-reply.js";
import { formatDuration } from "./jukebox-service.js";
import { parseCatalogScopedQuery, providerLabel } from "./music-catalog-router.js";
import type { SpotifyPlayableItem } from "./spotify-types.js";

export type FeishuCardHeaderTemplate =
  | "blue"
  | "wathet"
  | "turquoise"
  | "green"
  | "yellow"
  | "orange"
  | "red"
  | "carmine"
  | "violet"
  | "purple"
  | "indigo"
  | "grey";

export interface FeishuCard2 {
  schema: "2.0";
  config: {
    update_multi: boolean;
  };
  header: {
    template: FeishuCardHeaderTemplate;
    title: {
      tag: "plain_text";
      content: string;
    };
    subtitle?: {
      tag: "plain_text";
      content: string;
    };
  };
  body: {
    direction: "vertical";
    elements: Record<string, unknown>[];
  };
}

export type FeishuSwitchSourceProvider =
  | "spotify"
  | "netease"
  | "qq"
  | "apple"
  | "kugou"
  | "kuwo"
  | "bilibili"
  | "youtube";

export type FeishuAutomationFlag =
  | "autoDjEnabled"
  | "quietHoursEnabled"
  | "autoPauseEnabled"
  | "skipTodayAutoPause";

export type FeishuCardAction =
  | { action: "select_track"; sessionId: string; index: number; spawn?: boolean }
  | { action: "page_search"; sessionId: string; page: number; spawn?: boolean }
  | { action: "cancel_search"; sessionId: string; spawn?: boolean }
  | { action: "form_search"; query: string; spawn?: boolean }
  | {
      action: "switch_source";
      provider: FeishuSwitchSourceProvider;
      query: string;
      spawn?: boolean;
    }
  | { action: "queue_uri"; uri: string; spawn?: boolean }
  | { action: "toggle_playback"; target: "play" | "pause"; spawn?: boolean }
  | { action: "adjust_volume"; delta: number; spawn?: boolean }
  | { action: "set_volume"; percent: number; spawn?: boolean }
  | { action: "select_device"; deviceId: string; spawn?: boolean }
  | { action: "toggle_automation"; flag: FeishuAutomationFlag; spawn?: boolean }
  | { action: "show_queue"; spawn?: boolean }
  | { action: "refresh_queue"; spawn?: boolean }
  | { action: "show_current"; spawn?: boolean }
  | { action: "refresh_current"; spawn?: boolean }
  | { action: "show_lyrics"; spawn?: boolean }
  | { action: "refresh_lyrics"; spawn?: boolean }
  | { action: "show_radio"; spawn?: boolean }
  | { action: "refresh_radio"; spawn?: boolean }
  | { action: "show_devices"; spawn?: boolean }
  | { action: "show_status"; spawn?: boolean }
  | { action: "show_automation"; spawn?: boolean }
  | { action: "show_mine"; spawn?: boolean }
  | { action: "show_help"; spawn?: boolean }
  | { action: "show_leaderboard"; period?: import("./control-api.js").LeaderboardPeriod; spawn?: boolean }
  | { action: "random_pick"; spawn?: boolean }
  | { action: "queue_mood"; mood: string; spawn?: boolean }
  | { action: "skip_track"; spawn?: boolean };

export type CoverImageKeyMap = ReadonlyMap<string, string>;

const SKIP_CONFIRM_DIALOG = {
  title: "确认切歌？",
  text: "将立即切到下一首，所有人都能听到变化。",
} as const;

function skipConfirmDialogFor(skipVoteThreshold?: number): { title: string; text: string } {
  const threshold = Math.max(1, skipVoteThreshold ?? 1);
  if (threshold > 1) {
    return {
      title: "确认投票切歌？",
      text: `将投出 1 票切歌，满 ${threshold} 人投票后自动切到下一首（管理员可直切）。`,
    };
  }
  return SKIP_CONFIRM_DIALOG;
}

export type FeishuOutboundReply =
  | { kind: "text"; text: string }
  | { kind: "card"; card: FeishuCard2; fallbackText: string };

export interface FeishuCardToast {
  type: "success" | "info" | "warning" | "error";
  content: string;
}

export interface FeishuCardCallbackResponse {
  toast?: FeishuCardToast;
  card?: {
    type: "raw";
    data: FeishuCard2;
  };
}

export interface ParseCardActionExtras {
  formValue?: Record<string, unknown>;
  inputValue?: string;
  actionOption?: string;
}

const VALID_SWITCH_PROVIDERS = new Set<FeishuSwitchSourceProvider>([
  "spotify",
  "netease",
  "qq",
  "apple",
  "kugou",
  "kuwo",
  "bilibili",
  "youtube",
]);

const VALID_AUTOMATION_FLAGS = new Set<FeishuAutomationFlag>([
  "autoDjEnabled",
  "quietHoursEnabled",
  "autoPauseEnabled",
  "skipTodayAutoPause",
]);

export function parseFeishuCardAction(
  rawValue: unknown,
  extras?: ParseCardActionExtras,
): FeishuCardAction | null {
  let value = rawValue;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const action = typeof record.action === "string" ? record.action.trim() : "";
  const spawn = record.pinned === "1" || record.spawn === "1";
  const withSpawn = <T extends FeishuCardAction>(parsed: T): T => (
    spawn ? ({ ...parsed, spawn: true } as T) : parsed
  );

  switch (action) {
    case "select_track": {
      const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
      const rawIndex = record.index;
      const parsedIndex = typeof rawIndex === "number"
        ? rawIndex
        : typeof rawIndex === "string" && /^\d+$/.test(rawIndex.trim())
          ? Number(rawIndex.trim())
          : Number.NaN;
      if (!sessionId || !Number.isInteger(parsedIndex) || parsedIndex < 1 || parsedIndex > 10) {
        return null;
      }
      return withSpawn({ action: "select_track", sessionId, index: parsedIndex });
    }
    case "page_search": {
      const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
      const rawPage = record.page;
      const parsedPage = typeof rawPage === "number"
        ? rawPage
        : typeof rawPage === "string" && /^\d+$/.test(rawPage.trim())
          ? Number(rawPage.trim())
          : Number.NaN;
      if (!sessionId || !Number.isInteger(parsedPage) || parsedPage < 0 || parsedPage > 1) {
        return null;
      }
      return withSpawn({ action: "page_search", sessionId, page: parsedPage });
    }
    case "cancel_search": {
      const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
      if (!sessionId) return null;
      return withSpawn({ action: "cancel_search", sessionId });
    }
    case "form_search": {
      const formQuery = typeof extras?.formValue?.query === "string"
        ? extras.formValue.query
        : typeof extras?.inputValue === "string"
          ? extras.inputValue
          : typeof record.query === "string"
            ? record.query
            : "";
      const query = formQuery.trim();
      if (query.length > 200) return null;
      return withSpawn({ action: "form_search", query });
    }
    case "switch_source": {
      const rawProvider = typeof record.provider === "string" && record.provider.trim()
        ? record.provider.trim()
        : typeof extras?.actionOption === "string"
          ? extras.actionOption.trim()
          : "";
      const query = typeof record.query === "string" ? record.query.trim() : "";
      if (
        !VALID_SWITCH_PROVIDERS.has(rawProvider as FeishuSwitchSourceProvider)
        || !query
        || query.length > 160
      ) {
        return null;
      }
      return withSpawn({
        action: "switch_source",
        provider: rawProvider as FeishuSwitchSourceProvider,
        query,
      });
    }
    case "queue_uri": {
      const uri = typeof record.uri === "string" ? record.uri.trim() : "";
      if (!uri.startsWith("spotify:track:") || uri.length > 120) return null;
      return withSpawn({ action: "queue_uri", uri });
    }
    case "toggle_playback": {
      const target = typeof record.target === "string" ? record.target.trim() : "";
      if (target !== "play" && target !== "pause") return null;
      return withSpawn({ action: "toggle_playback", target });
    }
    case "adjust_volume": {
      const rawDelta = record.delta;
      const parsedDelta = typeof rawDelta === "number"
        ? rawDelta
        : typeof rawDelta === "string" && /^-?\d+$/.test(rawDelta.trim())
          ? Number(rawDelta.trim())
          : Number.NaN;
      if (!Number.isInteger(parsedDelta) || parsedDelta === 0 || parsedDelta < -50 || parsedDelta > 50) {
        return null;
      }
      return withSpawn({ action: "adjust_volume", delta: parsedDelta });
    }
    case "set_volume": {
      const rawPercent = record.percent ?? extras?.actionOption;
      const parsedPercent = typeof rawPercent === "number"
        ? rawPercent
        : typeof rawPercent === "string" && /^\d+$/.test(rawPercent.trim())
          ? Number(rawPercent.trim())
          : Number.NaN;
      if (!Number.isInteger(parsedPercent) || parsedPercent < 0 || parsedPercent > 100) {
        return null;
      }
      return withSpawn({ action: "set_volume", percent: parsedPercent });
    }
    case "select_device": {
      const rawDeviceId = typeof record.deviceId === "string" && record.deviceId.trim()
        ? record.deviceId.trim()
        : typeof extras?.actionOption === "string"
          ? extras.actionOption.trim()
          : "";
      if (!rawDeviceId || rawDeviceId.length > 128) return null;
      return withSpawn({ action: "select_device", deviceId: rawDeviceId });
    }
    case "toggle_automation": {
      const rawFlag = typeof record.flag === "string" ? record.flag.trim() : "";
      if (!VALID_AUTOMATION_FLAGS.has(rawFlag as FeishuAutomationFlag)) return null;
      return withSpawn({ action: "toggle_automation", flag: rawFlag as FeishuAutomationFlag });
    }
    case "queue_mood": {
      const rawMood = typeof record.mood === "string" && record.mood.trim()
        ? record.mood.trim()
        : typeof extras?.actionOption === "string"
          ? extras.actionOption.trim()
          : "";
      if (!rawMood || rawMood.length > 24) return null;
      return withSpawn({ action: "queue_mood", mood: rawMood });
    }
    case "show_leaderboard": {
      const period = parseLeaderboardPeriod(record.period);
      return withSpawn(period ? { action: "show_leaderboard", period } : { action: "show_leaderboard" });
    }
    case "show_queue":
    case "refresh_queue":
    case "show_current":
    case "refresh_current":
    case "show_lyrics":
    case "refresh_lyrics":
    case "show_radio":
    case "refresh_radio":
    case "show_devices":
    case "show_status":
    case "show_automation":
    case "show_mine":
    case "show_help":
    case "random_pick":
    case "skip_track":
      return withSpawn({ action });
    default:
      return null;
  }
}

export function collectReplyCoverImageUrls(reply: JukeboxReply): string[] {
  const urls = new Set<string>();
  switch (reply.kind) {
    case "search_results": {
      const pageSize = 5;
      const maxPage = Math.max(0, Math.ceil(reply.tracks.length / pageSize) - 1);
      const page = Math.min(Math.max(0, reply.page ?? 0), maxPage);
      const visible = reply.tracks.slice(page * pageSize, (page + 1) * pageSize);
      for (const track of visible) {
        const url = coverImageUrlForItem(track);
        if (url) urls.add(url);
      }
      break;
    }
    case "queued": {
      const url = coverImageUrlForItem(reply.track);
      if (url) urls.add(url);
      break;
    }
    case "batch_queued": {
      for (const track of reply.tracks.slice(0, 3)) {
        const url = coverImageUrlForItem(track);
        if (url) urls.add(url);
      }
      break;
    }
    case "current":
    case "radio": {
      const url = coverImageUrlForItem(reply.playback?.item);
      if (url) urls.add(url);
      break;
    }
    default:
      break;
  }
  return [...urls];
}

export function buildSearchResultsCard(
  reply: Extract<JukeboxReply, { kind: "search_results" }>,
  coverImageKeys?: CoverImageKeyMap,
): FeishuCard2 {
  const pageSize = 5;
  const totalTracks = reply.tracks.length;
  const maxPage = Math.max(0, Math.ceil(totalTracks / pageSize) - 1);
  const page = Math.min(Math.max(0, reply.page ?? 0), maxPage);
  const startIndex = page * pageSize;
  const visibleTracks = reply.tracks.slice(startIndex, startIndex + pageSize);
  const elements: Record<string, unknown>[] = [];

  visibleTracks.forEach((track, offset) => {
    const displayIndex = startIndex + offset + 1;
    const artists = formatChineseArtistsList(track.artists);
    const album = track.album?.name ?? "未知专辑";
    const duration = formatDuration(track.duration_ms);
    const source = track.catalog_source
      ? ` · ${providerLabel(track.catalog_source.provider)}`
      : "";
    const coverImg = coverImgElement(
      coverImageUrlForItem(track),
      track.name,
      coverImageKeys,
      "tiny",
    );

    const columns: Record<string, unknown>[] = [];
    if (coverImg) {
      columns.push({
        tag: "column",
        width: "auto",
        vertical_align: "center",
        elements: [coverImg],
      });
    }
    columns.push(
      {
        tag: "column",
        width: "weighted",
        weight: 4,
        vertical_align: "center",
        elements: [
          {
            tag: "markdown",
            content: `**${displayIndex}. ${markdownTrackTitle(track.name, track.external_urls?.spotify)}**\n${escapeMarkdown(artists)} · ${escapeMarkdown(album)} · ${duration}${escapeMarkdown(source)}`,
          },
        ],
      },
      {
        tag: "column",
        width: "auto",
        vertical_align: "center",
        elements: [
          callbackButton({
            elementId: `btn_select_${displayIndex}`,
            label: "加入队列",
            type: offset === 0 ? "primary" : "default",
            value: {
              action: "select_track",
              sessionId: reply.sessionId,
              index: String(displayIndex),
            },
          }),
        ],
      },
    );

    elements.push({
      tag: "column_set",
      flex_mode: "none",
      horizontal_spacing: "8px",
      horizontal_align: "left",
      columns,
    });
  });

  const footerButtons: Record<string, unknown>[] = [];
  if (totalTracks > pageSize) {
    const nextPage = page === 0 ? 1 : 0;
    footerButtons.push(
      callbackButton({
        elementId: "btn_page_search",
        label: page === 0
          ? `换一批（6-${Math.min(10, totalTracks)}）`
          : "上一页（1-5）",
        type: "default",
        value: {
          action: "page_search",
          sessionId: reply.sessionId,
          page: String(nextPage),
        },
      }),
    );
  }
  footerButtons.push(
    callbackButton({
      elementId: "btn_cancel_search",
      label: "取消",
      type: "default",
      value: {
        action: "cancel_search",
        sessionId: reply.sessionId,
      },
    }),
  );

  const switchers = sourceSwitchButtons(reply.query);
  const initiatorHint = reply.initiatedByName
    ? `由 ${escapeMarkdown(reply.initiatedByName)} 发起 · `
    : "";
  elements.push({ tag: "hr" });
  elements.push({
    tag: "markdown",
    content: `${initiatorHint}点击「加入队列」将排在当前歌曲后播放（${reply.expiresInMinutes} 分钟内有效，也可回复序号）。`,
  });
  elements.push(actionButtonRow(footerButtons));
  const sourceSelect = sourceSwitchSelectElement(reply.query);
  if (sourceSelect) {
    elements.push(sourceSelect);
  }
  for (let i = 0; i < switchers.length; i += 3) {
    elements.push(actionButtonRow(switchers.slice(i, i + 3)));
  }

  const baseSubtitle = reply.needsChoice
    ? "请点击选择要加入播放队列的歌曲"
    : "点按右侧按钮即可加入播放队列";
  const subtitle = totalTracks > pageSize
    ? `${baseSubtitle}（第 ${startIndex + 1}-${startIndex + visibleTracks.length} / 共 ${totalTracks} 条）`
    : baseSubtitle;

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "blue",
      title: {
        tag: "plain_text",
        content: truncateText(`🔎 搜索结果：${reply.query}`, 64),
      },
      subtitle: {
        tag: "plain_text",
        content: subtitle,
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

export function buildNotFoundCard(query: string, message: string): FeishuCard2 {
  const switchers = sourceSwitchButtons(query);
  const elements: Record<string, unknown>[] = [
    {
      tag: "markdown",
      content: escapeMarkdown(message),
    },
  ];
  if (switchers.length > 0) {
    elements.push({ tag: "hr" });
    for (let i = 0; i < switchers.length; i += 3) {
      elements.push(actionButtonRow(switchers.slice(i, i + 3)));
    }
  }
  const sourceSelect = sourceSwitchSelectElement(query);
  if (sourceSelect) {
    elements.push(sourceSelect);
  }
  elements.push({ tag: "hr" }, inlineSearchForm());
  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "orange",
      title: {
        tag: "plain_text",
        content: truncateText(`🔎 未搜到：${query}`, 64),
      },
      subtitle: {
        tag: "plain_text",
        content: "可一键切换曲库来源，或在下方重新搜歌",
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

export function buildQueuedCard(
  reply: Extract<JukeboxReply, { kind: "queued" }>,
  operatorName?: string,
  coverImageKeys?: CoverImageKeyMap,
): FeishuCard2 {
  const artists = formatChineseArtistsList(reply.track.artists);
  const album = reply.track.album?.name ?? "未知专辑";
  const duration = formatDuration(reply.track.duration_ms);
  const lines = [
    `**${markdownTrackTitle(reply.track.name, reply.track.external_urls?.spotify)}** — ${escapeMarkdown(artists)}`,
    `💿 ${escapeMarkdown(album)} · ${duration}`,
  ];
  if (reply.track.catalog_source) {
    lines.push(
      `🔗 来源：${escapeMarkdown(providerLabel(reply.track.catalog_source.provider))}（已匹配到 Spotify）`,
    );
  }
  if (reply.deviceName) {
    lines.push(`🔈 播放设备：${escapeMarkdown(reply.deviceName)}`);
  }
  const requester = reply.requestedByName || operatorName;
  if (requester) {
    lines.push(`🙋 点歌人：${escapeMarkdown(requester)}`);
  }
  lines.push(escapeMarkdown(reply.queueEstimate));
  if (!reply.persisted) {
    lines.push("⚠️ 已入队，但本地点歌记录暂未保存，请勿重复提交。");
  }

  const coverImg = coverImgElement(
    coverImageUrlForItem(reply.track),
    reply.track.name,
    coverImageKeys,
    "small",
  );
  const summaryElement: Record<string, unknown> = coverImg
    ? {
        tag: "column_set",
        flex_mode: "none",
        horizontal_spacing: "12px",
        horizontal_align: "left",
        columns: [
          { tag: "column", width: "auto", vertical_align: "top", elements: [coverImg] },
          {
            tag: "column",
            width: "weighted",
            weight: 4,
            vertical_align: "center",
            elements: [{ tag: "markdown", content: lines.join("\n") }],
          },
        ],
      }
    : {
        tag: "markdown",
        content: lines.join("\n"),
      };

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: reply.alreadyQueued ? "wathet" : "green",
      title: {
        tag: "plain_text",
        content: reply.alreadyQueued ? "ℹ️ 歌曲已在队列中" : "✅ 已加入播放队列",
      },
    },
    body: {
      direction: "vertical",
      elements: [
        summaryElement,
        { tag: "hr" },
        actionButtonRow([
          callbackButton({
            elementId: "btn_show_queue",
            label: "查看队列",
            type: "primary",
            value: { action: "show_queue" },
          }),
          callbackButton({
            elementId: "btn_show_current",
            label: "当前播放",
            type: "default",
            value: { action: "show_current" },
          }),
          callbackButton({
            elementId: "btn_leaderboard",
            label: "点歌榜",
            type: "default",
            value: { action: "show_leaderboard" },
          }),
        ]),
      ],
    },
  };
}

export function buildBatchQueuedCard(
  reply: Extract<JukeboxReply, { kind: "batch_queued" }>,
  coverImageKeys?: CoverImageKeyMap,
): FeishuCard2 {
  const elements: Record<string, unknown>[] = [];
  reply.tracks.forEach((track, index) => {
    const artists = formatChineseArtistsList(track.artists);
    const duration = formatDuration(track.duration_ms);
    const coverImg = coverImgElement(
      coverImageUrlForItem(track),
      track.name,
      coverImageKeys,
      "tiny",
    );
    const columns: Record<string, unknown>[] = [];
    if (coverImg) {
      columns.push({
        tag: "column",
        width: "auto",
        vertical_align: "center",
        elements: [coverImg],
      });
    }
    columns.push({
      tag: "column",
      width: "weighted",
      weight: 4,
      vertical_align: "center",
      elements: [
        {
          tag: "markdown",
          content: `**${index + 1}. ${markdownTrackTitle(track.name, track.external_urls?.spotify)}**\n${escapeMarkdown(artists)} · ${duration}`,
        },
      ],
    });
    elements.push({
      tag: "column_set",
      flex_mode: "none",
      horizontal_spacing: "8px",
      horizontal_align: "left",
      columns,
    });
  });

  const metaLines: string[] = [];
  if (reply.deviceName) metaLines.push(`🔈 播放设备：${escapeMarkdown(reply.deviceName)}`);
  if (reply.requestedByName) metaLines.push(`🙋 点歌人：${escapeMarkdown(reply.requestedByName)}`);
  if (reply.skippedCount > 0) metaLines.push(`ℹ️ 已跳过 ${reply.skippedCount} 首近期点过的曲目`);
  if (metaLines.length > 0) {
    elements.push({ tag: "hr" }, { tag: "markdown", content: metaLines.join("\n") });
  }
  elements.push(
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_show_queue",
        label: "查看队列",
        type: "primary",
        value: { action: "show_queue" },
      }),
      callbackButton({
        elementId: "btn_show_current",
        label: "当前播放",
        type: "default",
        value: { action: "show_current" },
      }),
      callbackButton({
        elementId: "btn_leaderboard",
        label: "点歌榜",
        type: "default",
        value: { action: "show_leaderboard" },
      }),
    ]),
  );

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "green",
      title: {
        tag: "plain_text",
        content: truncateText(`✅ 批量入队 ${reply.tracks.length} 首`, 64),
      },
      subtitle: {
        tag: "plain_text",
        content: truncateText(`来源：${reply.sourceTitle}`, 64),
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

export interface NowPlayingAnnouncementOptions {
  requesterOpenId?: string;
  mentionRequester?: boolean;
  skipVoteThreshold?: number;
}

export function buildNowPlayingAnnouncementCard(
  item: SpotifyPlayableItem,
  requestedByName: string,
  coverImageKeys?: CoverImageKeyMap,
  options?: NowPlayingAnnouncementOptions,
): FeishuCard2 {
  const spotifyLink = spotifyExternalLinkLine(item.external_urls?.spotify);
  const mentionTag = options?.mentionRequester && options.requesterOpenId?.trim()
    ? ` <at id="${options.requesterOpenId.trim()}"></at>`
    : "";
  const lines = [
    `**${escapeMarkdown(feishuTrackLabel(item))}**`,
    `🙋 点歌人：${escapeMarkdown(requestedByName)}${mentionTag}`,
  ];
  if (spotifyLink) lines.push(spotifyLink);
  lines.push("💡 对本卡片贴 ⏭️ 表情可投票切歌，贴 👍 可点赞。");

  const coverImg = coverImgElement(
    coverImageUrlForItem(item),
    item.name,
    coverImageKeys,
    "small",
  );
  const summary: Record<string, unknown> = coverImg
    ? {
        tag: "column_set",
        flex_mode: "none",
        horizontal_spacing: "12px",
        horizontal_align: "left",
        columns: [
          { tag: "column", width: "auto", vertical_align: "top", elements: [coverImg] },
          {
            tag: "column",
            width: "weighted",
            weight: 4,
            vertical_align: "center",
            elements: [{ tag: "markdown", content: lines.join("\n") }],
          },
        ],
      }
    : { tag: "markdown", content: lines.join("\n") };

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "turquoise",
      title: {
        tag: "plain_text",
        content: "🎵 轮到你点的歌开播啦",
      },
    },
    body: {
      direction: "vertical",
      elements: [
        summary,
        { tag: "hr" },
        actionButtonRow([
          callbackButton({
            elementId: "btn_show_queue",
            label: "查看队列",
            type: "default",
            value: { action: "show_queue" },
          }),
          callbackButton({
            elementId: "btn_show_lyrics",
            label: "查看歌词",
            type: "default",
            value: { action: "show_lyrics" },
          }),
          callbackButton({
            elementId: "btn_show_current",
            label: "当前播放",
            type: "default",
            value: { action: "show_current" },
          }),
          callbackButton({
            elementId: "btn_skip_track",
            label: (options?.skipVoteThreshold ?? 1) > 1 ? "投票切歌" : "切歌",
            type: "default",
            value: { action: "skip_track" },
            confirm: skipConfirmDialogFor(options?.skipVoteThreshold),
          }),
        ]),
        { tag: "hr" },
        { tag: "markdown", content: "**✨ 一键氛围歌单（自动入队 3 首）：**" },
        moodPresetButtonRow(),
      ],
    },
  };
}

export function buildQueueCard(
  reply: Extract<JukeboxReply, { kind: "queue" }>,
  notice?: string,
): FeishuCard2 {
  const lines: string[] = [];
  if (notice?.trim()) {
    lines.push(`**${escapeMarkdown(notice.trim())}**`, "");
  }
  if (reply.currentlyPlaying) {
    const requesterSuffix = reply.currentlyPlayingRequestedByName
      ? ` · 由 ${reply.currentlyPlayingRequestedByName} 点`
      : "";
    lines.push(
      `**正在播放**：${escapeMarkdown(feishuTrackLabel(reply.currentlyPlaying))}${escapeMarkdown(requesterSuffix)}`,
    );
  } else {
    lines.push("**正在播放**：当前没有播放曲目");
  }
  lines.push("");
  lines.push("**接下来排队：**");

  const primaryUpcoming = reply.upcoming.slice(0, 5);
  const extraUpcoming = reply.upcoming.slice(5);

  if (reply.upcoming.length === 0) {
    lines.push("（队列为空）");
  } else {
    for (const entry of primaryUpcoming) {
      const details = [
        entry.requestedByName ? `由 ${entry.requestedByName} 点` : null,
        entry.estimatedWaitMs === null ? null : formatWaitLabel(entry.estimatedWaitMs),
      ].filter((value): value is string => Boolean(value));
      const suffix = details.length > 0 ? ` · ${details.join(" · ")}` : "";
      lines.push(`${entry.position}. ${escapeMarkdown(feishuTrackLabel(entry.item))}${escapeMarkdown(suffix)}`);
    }
    if (extraUpcoming.length === 0 && reply.totalUpcoming > reply.upcoming.length) {
      lines.push(`…另有 ${reply.totalUpcoming - reply.upcoming.length} 首`);
    }
  }

  const skipThreshold = reply.skipVoteThreshold ?? 1;
  const skipLabel = skipThreshold > 1
    ? `投票切歌${reply.currentSkipVotes ? ` (${reply.currentSkipVotes}/${skipThreshold})` : ""}`
    : "切歌";

  const queueElements: Record<string, unknown>[] = [
    {
      tag: "markdown",
      content: lines.join("\n"),
    },
  ];

  if (extraUpcoming.length > 0) {
    const extraLines = extraUpcoming.map((entry) => {
      const details = [
        entry.requestedByName ? `由 ${entry.requestedByName} 点` : null,
        entry.estimatedWaitMs === null ? null : formatWaitLabel(entry.estimatedWaitMs),
      ].filter((value): value is string => Boolean(value));
      const suffix = details.length > 0 ? ` · ${details.join(" · ")}` : "";
      return `${entry.position}. ${escapeMarkdown(feishuTrackLabel(entry.item))}${escapeMarkdown(suffix)}`;
    });
    if (reply.totalUpcoming > reply.upcoming.length) {
      extraLines.push(`…另有 ${reply.totalUpcoming - reply.upcoming.length} 首`);
    }
    queueElements.push(
      collapsiblePanel(
        `展开更多排队（还有 ${reply.totalUpcoming - primaryUpcoming.length} 首）`,
        [{ tag: "markdown", content: extraLines.join("\n") }],
      ),
    );
  }

  queueElements.push(
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_refresh_queue",
        label: "刷新队列",
        type: "default",
        value: { action: "refresh_queue" },
      }),
      callbackButton({
        elementId: "btn_skip_track",
        label: skipLabel,
        type: "primary",
        value: { action: "skip_track" },
        confirm: skipConfirmDialogFor(skipThreshold),
      }),
      callbackButton({
        elementId: "btn_show_current",
        label: "当前播放",
        type: "default",
        value: { action: "show_current" },
      }),
      callbackButton({
        elementId: "btn_random_pick",
        label: "随机一首",
        type: "default",
        value: { action: "random_pick" },
      }),
      callbackButton({
        elementId: "btn_show_help",
        label: "主菜单",
        type: "default",
        value: { action: "show_help" },
      }),
    ]),
  );

  if (reply.upcoming.length === 0) {
    queueElements.push(
      { tag: "hr" },
      { tag: "markdown", content: "**✨ 队列空着？一键氛围歌单（入队 3 首）：**" },
      moodPresetButtonRow(),
      moodPresetSelectElement(),
    );
  }

  queueElements.push({ tag: "hr" }, inlineSearchForm());

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "indigo",
      title: {
        tag: "plain_text",
        content: "🎶 当前播放队列",
      },
    },
    body: {
      direction: "vertical",
      elements: queueElements,
    },
  };
}

export function buildCurrentCard(
  reply: Extract<JukeboxReply, { kind: "current" }>,
  coverImageKeys?: CoverImageKeyMap,
  notice?: string,
): FeishuCard2 {
  const playback = reply.playback;
  let bodyContent = "当前没有检测到正在播放的曲目。";
  let title = "🎵 当前播放";
  let template: FeishuCardHeaderTemplate = "grey";
  let coverImg: Record<string, unknown> | null = null;
  const isPlaying = Boolean(playback?.is_playing);

  if (playback?.item) {
    title = isPlaying ? "▶️ 正在播放" : "⏸️ 已暂停";
    template = isPlaying ? "turquoise" : "orange";
    const progressMs = playback.progress_ms ?? 0;
    const durationMs = playback.item.duration_ms;
    const progress = `${renderProgressBar(progressMs, durationMs)} ${formatDuration(progressMs)} / ${formatDuration(durationMs)}`;
    const volumeSuffix = typeof playback.device?.volume_percent === "number"
      ? ` · 音量 ${playback.device.volume_percent}%`
      : "";
    const spotifyLink = spotifyExternalLinkLine(playback.item.external_urls?.spotify);
    const lines: string[] = [];
    if (notice?.trim()) {
      lines.push(`**${escapeMarkdown(notice.trim())}**`, "");
    }
    lines.push(
      `**${escapeMarkdown(feishuTrackLabel(playback.item))}**`,
      `⏱️ ${progress}`,
      `🔈 设备：${escapeMarkdown(playback.device?.name ?? "未知设备")}${volumeSuffix}`,
    );
    if (reply.requestedByName) {
      lines.push(`🙋 点歌人：${escapeMarkdown(reply.requestedByName)}`);
    }
    if (spotifyLink) {
      lines.push(spotifyLink);
    }
    bodyContent = lines.join("\n");
    coverImg = coverImgElement(
      coverImageUrlForItem(playback.item),
      playback.item.name,
      coverImageKeys,
      "small",
    );
  } else if (notice?.trim()) {
    bodyContent = `**${escapeMarkdown(notice.trim())}**\n\n${bodyContent}`;
  }

  const contentElement: Record<string, unknown> = coverImg
    ? {
        tag: "column_set",
        flex_mode: "none",
        horizontal_spacing: "12px",
        horizontal_align: "left",
        columns: [
          { tag: "column", width: "auto", vertical_align: "top", elements: [coverImg] },
          {
            tag: "column",
            width: "weighted",
            weight: 4,
            vertical_align: "center",
            elements: [{ tag: "markdown", content: bodyContent }],
          },
        ],
      }
    : {
        tag: "markdown",
        content: bodyContent,
      };

  const skipThreshold = reply.skipVoteThreshold ?? 1;
  const skipLabel = skipThreshold > 1
    ? `投票切歌${reply.currentSkipVotes ? ` (${reply.currentSkipVotes}/${skipThreshold})` : ""}`
    : "切歌";

  const elements: Record<string, unknown>[] = [
    contentElement,
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_refresh_current",
        label: "刷新",
        type: "default",
        value: { action: "refresh_current" },
      }),
      callbackButton({
        elementId: "btn_skip_track",
        label: skipLabel,
        type: "primary",
        value: { action: "skip_track" },
        confirm: skipConfirmDialogFor(skipThreshold),
      }),
      callbackButton({
        elementId: "btn_show_lyrics",
        label: "查看歌词",
        type: "default",
        value: { action: "show_lyrics" },
      }),
      callbackButton({
        elementId: "btn_show_queue",
        label: "查看队列",
        type: "default",
        value: { action: "show_queue" },
      }),
      callbackButton({
        elementId: "btn_show_help",
        label: "主菜单",
        type: "default",
        value: { action: "show_help" },
      }),
    ]),
  ];

  if (playback?.item) {
    elements.push(
      collapsiblePanel("⚙️ 管理员控制（暂停 / 音量 / 设备 / 自动化）", [
        actionButtonRow([
          callbackButton({
            elementId: "btn_toggle_play",
            label: isPlaying ? "暂停" : "继续",
            type: "default",
            value: { action: "toggle_playback", target: isPlaying ? "pause" : "play" },
          }),
          callbackButton({
            elementId: "btn_vol_down",
            label: "音量 -10%",
            type: "default",
            value: { action: "adjust_volume", delta: "-10" },
          }),
          callbackButton({
            elementId: "btn_vol_up",
            label: "音量 +10%",
            type: "default",
            value: { action: "adjust_volume", delta: "10" },
          }),
          callbackButton({
            elementId: "btn_show_devices",
            label: "切换设备",
            type: "default",
            value: { action: "show_devices" },
          }),
          callbackButton({
            elementId: "btn_show_auto",
            label: "自动化",
            type: "default",
            value: { action: "show_automation" },
          }),
        ]),
        volumePresetSelectElement(),
      ]),
    );
  }

  elements.push({ tag: "hr" }, inlineSearchForm());

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template,
      title: {
        tag: "plain_text",
        content: title,
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

export function buildHelpCard(
  reply: Extract<JukeboxReply, { kind: "help" }>,
): FeishuCard2 {
  const lines = [
    "• **直接搜歌**：`@机器人 晴天 周杰伦`（或在下方输入框直接搜歌）",
    "• **多源搜歌**：`点歌 网易云/QQ音乐/Apple Music/酷狗/酷我/B站 歌名`",
    "• **单曲链接 / 引用**：发 8 大音乐平台链接，或引用同事分享的歌 `@机器人 点歌`",
    "• **歌单批量**：`来点轻音乐` / `午休歌单` / `歌单 <Spotify 歌单链接>`（一次入队 3 首）",
    "• **常用命令**：`当前` / `队列` / `歌词` / `实时面板` / `切歌` / `我的点歌` / `点歌榜` / `随机` / `状态`",
  ];
  if (reply.isAdmin) {
    lines.push("• **管理员命令**：`暂停` / `继续` / `音量 35` / `设备` / `自动化`");
  }

  const pinned = { pinned: "1" } as const;
  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "wathet",
      title: {
        tag: "plain_text",
        content: "🎧 飞书群点歌助手",
      },
      subtitle: {
        tag: "plain_text",
        content: "可置顶本卡片，点按或搜歌将新发结果卡而不覆盖主菜单",
      },
    },
    body: {
      direction: "vertical",
      elements: [
        {
          tag: "markdown",
          content: lines.join("\n"),
        },
        { tag: "hr" },
        inlineSearchForm(true),
        { tag: "hr" },
        actionButtonRow([
          callbackButton({
            elementId: "btn_show_current",
            label: "当前播放",
            type: "primary",
            value: { action: "show_current", ...pinned },
          }),
          callbackButton({
            elementId: "btn_show_queue",
            label: "查看队列",
            type: "default",
            value: { action: "show_queue", ...pinned },
          }),
          callbackButton({
            elementId: "btn_show_lyrics",
            label: "查看歌词",
            type: "default",
            value: { action: "show_lyrics", ...pinned },
          }),
          callbackButton({
            elementId: "btn_leaderboard",
            label: "点歌榜",
            type: "default",
            value: { action: "show_leaderboard", ...pinned },
          }),
          callbackButton({
            elementId: "btn_random_pick",
            label: "随机一首",
            type: "default",
            value: { action: "random_pick", ...pinned },
          }),
          callbackButton({
            elementId: "btn_skip_track",
            label: (reply.skipVoteThreshold ?? 1) > 1 ? "投票切歌" : "切歌",
            type: "default",
            value: { action: "skip_track", ...pinned },
            confirm: skipConfirmDialogFor(reply.skipVoteThreshold),
          }),
        ]),
        actionButtonRow([
          callbackButton({
            elementId: "btn_show_radio",
            label: "📻 实时电台大屏",
            type: "default",
            value: { action: "show_radio", ...pinned },
          }),
          callbackButton({
            elementId: "btn_show_mine",
            label: "我的点歌",
            type: "default",
            value: { action: "show_mine", ...pinned },
          }),
          callbackButton({
            elementId: "btn_show_devices",
            label: "播放设备",
            type: "default",
            value: { action: "show_devices", ...pinned },
          }),
          callbackButton({
            elementId: "btn_show_status",
            label: "运行状态",
            type: "default",
            value: { action: "show_status", ...pinned },
          }),
        ]),
        { tag: "hr" },
        { tag: "markdown", content: "**✨ 一键氛围歌单（自动入队 3 首）：**" },
        moodPresetButtonRow(true),
        moodPresetSelectElement(true),
      ],
    },
  };
}

export function buildMineCard(
  reply: Extract<JukeboxReply, { kind: "mine" }>,
): FeishuCard2 {
  const elements: Record<string, unknown>[] = [
    { tag: "markdown", content: "**最近点过：**" },
  ];

  if (reply.recentRequests.length === 0) {
    elements.push({ tag: "markdown", content: "（暂无记录）" });
  } else {
    reply.recentRequests.forEach((record, index) => {
      elements.push({
        tag: "column_set",
        flex_mode: "none",
        horizontal_spacing: "8px",
        horizontal_align: "left",
        columns: [
          {
            tag: "column",
            width: "weighted",
            weight: 4,
            vertical_align: "center",
            elements: [
              {
                tag: "markdown",
                content: `${index + 1}. **${escapeMarkdown(record.trackName)}** — ${escapeMarkdown(formatChineseArtistsList(record.artists))}`,
              },
            ],
          },
          {
            tag: "column",
            width: "auto",
            vertical_align: "center",
            elements: [
              callbackButton({
                elementId: `btn_mine_${index + 1}`,
                label: "再点",
                type: "default",
                value: {
                  action: "queue_uri",
                  uri: record.trackUri,
                },
              }),
            ],
          },
        ],
      });
    });
  }

  const queueLines: string[] = ["**正在排队：**"];
  if (reply.queueUnavailable) {
    queueLines.push("排队信息暂不可用。");
  } else if (reply.queuedMatches.length === 0) {
    queueLines.push("暂无可可靠匹配的点歌。");
  } else {
    for (const match of reply.queuedMatches) {
      const wait = match.estimatedWaitMs === null
        ? "等待时间暂不可用"
        : formatWaitLabel(match.estimatedWaitMs);
      queueLines.push(
        `第 ${match.position} 首 · ${escapeMarkdown(feishuTrackLabel(match.item))} · ${wait}`,
      );
    }
  }
  elements.push({ tag: "hr" }, { tag: "markdown", content: queueLines.join("\n") });
  elements.push(
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_show_queue",
        label: "查看队列",
        type: "primary",
        value: { action: "show_queue" },
      }),
      callbackButton({
        elementId: "btn_show_current",
        label: "当前播放",
        type: "default",
        value: { action: "show_current" },
      }),
      callbackButton({
        elementId: "btn_leaderboard",
        label: "点歌榜",
        type: "default",
        value: { action: "show_leaderboard" },
      }),
      callbackButton({
        elementId: "btn_show_help",
        label: "主菜单",
        type: "default",
        value: { action: "show_help" },
      }),
    ]),
  );

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "purple",
      title: {
        tag: "plain_text",
        content: "🎧 我的点歌",
      },
      subtitle: {
        tag: "plain_text",
        content: reply.userName
          ? truncateText(`${reply.userName} 的最近点歌与排队进度`, 64)
          : "最近点歌与排队进度",
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

function parseLeaderboardPeriod(
  value: unknown,
): import("./control-api.js").LeaderboardPeriod | undefined {
  if (value === "all" || value === "30d" || value === "7d" || value === "today") {
    return value;
  }
  return undefined;
}

function formatLeaderboardDate(timestamp: number): string {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function leaderboardPeriodText(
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
      return "累计总榜";
  }
}

export function buildLeaderboardCard(
  reply: Extract<JukeboxReply, { kind: "leaderboard" }>,
): FeishuCard2 {
  const period = reply.period ?? "all";
  const periodLabel = leaderboardPeriodText(period);
  const sinceSuffix = period === "all" && reply.sinceAt !== null
    ? ` · 自 ${formatLeaderboardDate(reply.sinceAt)} 起持续记录`
    : "";
  const elements: Record<string, unknown>[] = [
    actionButtonRow([
      callbackButton({
        elementId: "btn_board_all",
        label: "总榜",
        type: period === "all" ? "primary" : "default",
        value: { action: "show_leaderboard", period: "all" },
      }),
      callbackButton({
        elementId: "btn_board_30d",
        label: "近 30 天",
        type: period === "30d" ? "primary" : "default",
        value: { action: "show_leaderboard", period: "30d" },
      }),
      callbackButton({
        elementId: "btn_board_7d",
        label: "近 7 天",
        type: period === "7d" ? "primary" : "default",
        value: { action: "show_leaderboard", period: "7d" },
      }),
      callbackButton({
        elementId: "btn_board_today",
        label: "今日",
        type: period === "today" ? "primary" : "default",
        value: { action: "show_leaderboard", period: "today" },
      }),
    ]),
  ];
  if (reply.totalRequests === 0) {
    elements.push({
      tag: "markdown",
      content: `${periodLabel}暂无点歌记录，快 \`@机器人 歌名\` 或在下方输入框点第一首歌吧！`,
    });
  } else {
    elements.push({ tag: "markdown", content: "**🔥 热门曲目**" });
    reply.topTracks.forEach((entry, index) => {
      elements.push({
        tag: "column_set",
        flex_mode: "none",
        horizontal_spacing: "8px",
        horizontal_align: "left",
        columns: [
          {
            tag: "column",
            width: "weighted",
            weight: 4,
            vertical_align: "center",
            elements: [
              {
                tag: "markdown",
                content: `${index + 1}. **${escapeMarkdown(entry.trackName)}** — ${escapeMarkdown(formatChineseArtistsList(entry.artists))}（${entry.count} 次）`,
              },
            ],
          },
          {
            tag: "column",
            width: "auto",
            vertical_align: "center",
            elements: [
              callbackButton({
                elementId: `btn_top_${index + 1}`,
                label: "再点",
                type: index === 0 ? "primary" : "default",
                value: {
                  action: "queue_uri",
                  uri: entry.trackUri,
                },
              }),
            ],
          },
        ],
      });
    });

    if (reply.topRequesters.length > 0) {
      elements.push(
        { tag: "hr" },
        { tag: "markdown", content: "**🌟 点歌达人**" },
        simpleTable(
          [
            { name: "rank", displayName: "排名", width: "auto" },
            { name: "name", displayName: "同事", width: "auto" },
            { name: "count", displayName: "点歌数", width: "auto" },
          ],
          reply.topRequesters.map((entry, index) => ({
            rank: `#${index + 1}`,
            name: entry.requestedByName,
            count: `${entry.count} 首`,
          })),
        ),
      );
    }
  }

  elements.push(
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_refresh_board",
        label: "刷新榜单",
        type: "default",
        value: { action: "show_leaderboard", period },
      }),
      callbackButton({
        elementId: "btn_show_queue",
        label: "查看队列",
        type: "primary",
        value: { action: "show_queue" },
      }),
      callbackButton({
        elementId: "btn_show_current",
        label: "当前播放",
        type: "default",
        value: { action: "show_current" },
      }),
      callbackButton({
        elementId: "btn_show_help",
        label: "主菜单",
        type: "default",
        value: { action: "show_help" },
      }),
    ]),
    { tag: "hr" },
    inlineSearchForm(),
  );

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "yellow",
      title: {
        tag: "plain_text",
        content: "🏆 办公室点歌榜",
      },
      subtitle: {
        tag: "plain_text",
        content: reply.totalRequests > 0
          ? `${periodLabel} · 共点歌 ${reply.totalRequests} 次${sinceSuffix}`
          : `${periodLabel}统计${sinceSuffix}`,
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

export function buildSkipVoteCard(
  reply: Extract<JukeboxReply, { kind: "skip_vote" }>,
): FeishuCard2 {
  const remaining = Math.max(1, reply.requiredVotes - reply.currentVotes);
  const progress = renderProgressBar(reply.currentVotes, reply.requiredVotes, 10);
  const lines: string[] = [];
  if (reply.trackName) {
    lines.push(`**当前曲目**：${escapeMarkdown(reply.trackName)}`);
  }
  lines.push(
    `🗳️ **投票进度**：${progress} **${reply.currentVotes} / ${reply.requiredVotes}**`,
    `🙋 **已投票同事**：${escapeMarkdown(reply.voters.join("、") || "暂无")}`,
    `还差 **${remaining}** 位不同同事投票即可自动切到下一首（管理员可直接切歌）。`,
  );

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "orange",
      title: {
        tag: "plain_text",
        content: `🗳️ 切歌投票中（${reply.currentVotes}/${reply.requiredVotes}）`,
      },
      subtitle: {
        tag: "plain_text",
        content: "点击下方按钮跟投一票，或在消息上贴 ⏭️ 表情参与",
      },
    },
    body: {
      direction: "vertical",
      elements: [
        { tag: "markdown", content: lines.join("\n") },
        { tag: "hr" },
        actionButtonRow([
          callbackButton({
            elementId: "btn_vote_skip",
            label: `🗳️ 跟投一票 (${reply.currentVotes}/${reply.requiredVotes})`,
            type: "primary",
            value: { action: "skip_track" },
          }),
          callbackButton({
            elementId: "btn_show_queue",
            label: "查看队列",
            type: "default",
            value: { action: "show_queue" },
          }),
          callbackButton({
            elementId: "btn_show_current",
            label: "当前播放",
            type: "default",
            value: { action: "show_current" },
          }),
        ]),
      ],
    },
  };
}

export function buildLyricsCard(
  reply: Extract<JukeboxReply, { kind: "lyrics" }>,
): FeishuCard2 {
  const elements: Record<string, unknown>[] = [];
  if (!reply.trackName) {
    elements.push({ tag: "markdown", content: "当前没有正在播放的曲目，无法显示歌词。" });
  } else if (!reply.found) {
    elements.push({
      tag: "markdown",
      content: `**${escapeMarkdown(reply.trackName)}**${reply.artistName ? ` — ${escapeMarkdown(reply.artistName)}` : ""}\n\n暂未找到这首歌的公开歌词。`,
    });
  } else {
    const headerLine = `**${escapeMarkdown(reply.trackName)}**${reply.artistName ? ` — ${escapeMarkdown(reply.artistName)}` : ""}`;
    if (reply.synced && reply.lines.length > 0) {
      const progressMs = reply.progressMs ?? 0;
      let activeIndex = 0;
      for (let i = 0; i < reply.lines.length; i += 1) {
        if (reply.lines[i]!.timeMs <= progressMs) activeIndex = i;
        else break;
      }
      const start = Math.max(0, activeIndex - 2);
      const end = Math.min(reply.lines.length, activeIndex + 4);
      const snippet = reply.lines.slice(start, end).map((line, offset) => {
        const idx = start + offset;
        const safe = escapeMarkdown(line.text);
        return idx === activeIndex ? `▶ **${safe}**` : safe;
      });
      elements.push({
        tag: "markdown",
        content: [
          headerLine,
          typeof reply.progressMs === "number" && typeof reply.durationMs === "number"
            ? `⏱️ ${formatDuration(reply.progressMs)} / ${formatDuration(reply.durationMs)}`
            : null,
          "",
          ...snippet,
        ].filter((line): line is string => line !== null).join("\n"),
      });
      const fullText = truncateText(
        reply.lines.map((line) => escapeMarkdown(line.text)).join("\n"),
        2_800,
      );
      elements.push(
        collapsiblePanel("📜 展开完整歌词", [{ tag: "markdown", content: fullText }]),
      );
    } else {
      const allLines = (reply.plainLyrics ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const preview = allLines.slice(0, 8).map(escapeMarkdown).join("\n");
      elements.push({
        tag: "markdown",
        content: `${headerLine}\n\n${preview}`,
      });
      if (allLines.length > 8) {
        const rest = truncateText(allLines.map(escapeMarkdown).join("\n"), 2_800);
        elements.push(
          collapsiblePanel("📜 展开完整歌词", [{ tag: "markdown", content: rest }]),
        );
      }
    }
  }

  elements.push(
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_refresh_lyrics",
        label: "刷新歌词",
        type: "primary",
        value: { action: "refresh_lyrics" },
      }),
      callbackButton({
        elementId: "btn_show_current",
        label: "当前播放",
        type: "default",
        value: { action: "show_current" },
      }),
      callbackButton({
        elementId: "btn_show_queue",
        label: "查看队列",
        type: "default",
        value: { action: "show_queue" },
      }),
      callbackButton({
        elementId: "btn_show_help",
        label: "主菜单",
        type: "default",
        value: { action: "show_help" },
      }),
    ]),
  );

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "violet",
      title: {
        tag: "plain_text",
        content: "🎤 当前歌词",
      },
      ...(reply.trackName
        ? {
            subtitle: {
              tag: "plain_text",
              content: truncateText(
                reply.artistName ? `${reply.trackName} — ${reply.artistName}` : reply.trackName,
                64,
              ),
            },
          }
        : {}),
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

export function buildLiveRadioCard(
  reply: Extract<JukeboxReply, { kind: "radio" }>,
  coverImageKeys?: CoverImageKeyMap,
  notice?: string,
): FeishuCard2 {
  const playback = reply.playback;
  const isPlaying = Boolean(playback?.is_playing);
  const pinned = { pinned: "1" } as const;
  const elements: Record<string, unknown>[] = [];

  if (notice?.trim()) {
    elements.push({ tag: "markdown", content: `**${escapeMarkdown(notice.trim())}**` });
  }

  if (playback?.item) {
    const progressMs = playback.progress_ms ?? 0;
    const durationMs = playback.item.duration_ms;
    const progress = `${renderProgressBar(progressMs, durationMs)} ${formatDuration(progressMs)} / ${formatDuration(durationMs)}`;
    const volumeSuffix = typeof playback.device?.volume_percent === "number"
      ? ` · 音量 ${playback.device.volume_percent}%`
      : "";
    const lines = [
      `${isPlaying ? "▶️ **正在播放**" : "⏸️ **已暂停**"}：${escapeMarkdown(feishuTrackLabel(playback.item))}`,
      `⏱️ ${progress}`,
      `🔈 ${escapeMarkdown(playback.device?.name ?? "未知设备")}${volumeSuffix}`,
    ];
    if (reply.currentlyPlayingRequestedByName) {
      lines.push(`🙋 点歌人：${escapeMarkdown(reply.currentlyPlayingRequestedByName)}`);
    }
    const spotifyLink = spotifyExternalLinkLine(playback.item.external_urls?.spotify);
    if (spotifyLink) lines.push(spotifyLink);

    const coverImg = coverImgElement(
      coverImageUrlForItem(playback.item),
      playback.item.name,
      coverImageKeys,
      "small",
    );
    elements.push(
      coverImg
        ? {
            tag: "column_set",
            flex_mode: "none",
            horizontal_spacing: "12px",
            horizontal_align: "left",
            columns: [
              { tag: "column", width: "auto", vertical_align: "top", elements: [coverImg] },
              {
                tag: "column",
                width: "weighted",
                weight: 4,
                vertical_align: "center",
                elements: [{ tag: "markdown", content: lines.join("\n") }],
              },
            ],
          }
        : { tag: "markdown", content: lines.join("\n") },
    );
  } else {
    elements.push({ tag: "markdown", content: "当前没有检测到正在播放的曲目，快来点第一首歌吧！" });
  }

  elements.push({ tag: "hr" });
  if (reply.upcoming.length === 0) {
    elements.push({ tag: "markdown", content: "**接下来排队**：（队列为空）" });
  } else {
    elements.push(
      {
        tag: "markdown",
        content: `**接下来排队（共 ${reply.totalUpcoming} 首）**`,
      },
      simpleTable(
        [
          { name: "pos", displayName: "#", width: "auto" },
          { name: "track", displayName: "曲目", width: "auto" },
          { name: "requester", displayName: "点歌人", width: "auto" },
        ],
        reply.upcoming.slice(0, 5).map((entry) => ({
          pos: String(entry.position),
          track: truncateText(feishuTrackLabel(entry.item), 36),
          requester: entry.requestedByName ?? "—",
        })),
      ),
    );
  }

  const skipThreshold = reply.skipVoteThreshold ?? 1;
  const skipLabel = skipThreshold > 1
    ? `投票切歌${reply.currentSkipVotes ? ` (${reply.currentSkipVotes}/${skipThreshold})` : ""}`
    : "切歌";

  elements.push(
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_refresh_radio",
        label: "刷新大屏",
        type: "primary",
        value: { action: "refresh_radio" },
      }),
      callbackButton({
        elementId: "btn_skip_track",
        label: skipLabel,
        type: "default",
        value: { action: "skip_track", ...pinned },
        confirm: skipConfirmDialogFor(skipThreshold),
      }),
      callbackButton({
        elementId: "btn_show_lyrics",
        label: "查看歌词",
        type: "default",
        value: { action: "show_lyrics", ...pinned },
      }),
      callbackButton({
        elementId: "btn_show_queue",
        label: "完整队列",
        type: "default",
        value: { action: "show_queue", ...pinned },
      }),
      callbackButton({
        elementId: "btn_leaderboard",
        label: "点歌榜",
        type: "default",
        value: { action: "show_leaderboard", ...pinned },
      }),
    ]),
    { tag: "hr" },
    inlineSearchForm(true),
  );

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: isPlaying ? "turquoise" : "indigo",
      title: {
        tag: "plain_text",
        content: "📻 办公唱机 · 实时电台大屏",
      },
      subtitle: {
        tag: "plain_text",
        content: "可置顶本卡片：切歌/入队自动刷新，下方搜歌不覆盖大屏",
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

export function buildDevicesCard(
  reply: Extract<JukeboxReply, { kind: "devices" }>,
  notice?: string,
): FeishuCard2 {
  const elements: Record<string, unknown>[] = [];
  if (notice?.trim()) {
    elements.push({ tag: "markdown", content: `**${escapeMarkdown(notice.trim())}**` });
  }
  if (reply.devices.length === 0) {
    elements.push({
      tag: "markdown",
      content: "没有发现 Spotify 设备。请打开公司电脑上的 Spotify，并先手动播放一次。",
    });
  } else {
    elements.push(
      simpleTable(
        [
          { name: "status", displayName: "状态", width: "auto" },
          { name: "name", displayName: "设备名称", width: "auto" },
          { name: "type", displayName: "类型", width: "auto" },
          { name: "volume", displayName: "音量", width: "auto" },
        ],
        reply.devices.map((device) => ({
          status: device.is_active ? "🟢 活跃" : (device.is_restricted ? "🔒 受限" : "⚪ 待机"),
          name: truncateText(device.name, 28),
          type: device.type,
          volume: device.volume_percent === null ? "未知" : `${device.volume_percent}%`,
        })),
      ),
    );
    const selectable = reply.devices.filter((device) => device.id && !device.is_restricted);
    if (selectable.length > 0) {
      elements.push(
        { tag: "hr" },
        {
          tag: "select_static",
          element_id: "sel_device",
          placeholder: {
            tag: "plain_text",
            content: "管理员：选择要切换的播放设备…",
          },
          options: selectable.slice(0, 15).map((device) => ({
            text: {
              tag: "plain_text",
              content: truncateText(`${device.is_active ? "🟢 " : ""}${device.name} (${device.type})`, 48),
            },
            value: device.id!,
          })),
          behaviors: [
            {
              type: "callback",
              value: { action: "select_device" },
            },
          ],
        },
      );
    }
  }

  elements.push(
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_refresh_dev",
        label: "刷新设备",
        type: "primary",
        value: { action: "show_devices" },
      }),
      callbackButton({
        elementId: "btn_show_current",
        label: "当前播放",
        type: "default",
        value: { action: "show_current" },
      }),
      callbackButton({
        elementId: "btn_show_help",
        label: "主菜单",
        type: "default",
        value: { action: "show_help" },
      }),
    ]),
  );

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "blue",
      title: {
        tag: "plain_text",
        content: "🔈 Spotify 播放设备",
      },
      subtitle: {
        tag: "plain_text",
        content: reply.devices.length > 0
          ? `共检测到 ${reply.devices.length} 台设备（切换设备需管理员权限）`
          : "暂无在线播放设备",
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

export function buildAutomationCard(
  reply: Extract<JukeboxReply, { kind: "automation" }>,
  notice?: string,
): FeishuCard2 {
  const s = reply.settings;
  const elements: Record<string, unknown>[] = [];
  if (notice?.trim()) {
    elements.push({ tag: "markdown", content: `**${escapeMarkdown(notice.trim())}**` });
  }
  elements.push(
    simpleTable(
      [
        { name: "item", displayName: "自动化项目", width: "auto" },
        { name: "state", displayName: "状态", width: "auto" },
        { name: "detail", displayName: "说明", width: "auto" },
      ],
      [
        {
          item: "歌荒自动续播",
          state: s.autoDjEnabled ? "🟢 开启" : "⚪ 关闭",
          detail: `歌单：${s.autoDjMood}`,
        },
        {
          item: "午休静音时段",
          state: s.quietHoursEnabled ? "🟢 开启" : "⚪ 关闭",
          detail: `${s.quietStart}–${s.quietEnd} · ${s.quietVolume}%`,
        },
        {
          item: "下班定时暂停",
          state: s.autoPauseEnabled
            ? (reply.autoPauseSkippedToday ? "🌙 今晚已跳过" : "🟢 开启")
            : "⚪ 关闭",
          detail: `每日 ${s.autoPauseTime}`,
        },
      ],
    ),
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_auto_dj",
        label: s.autoDjEnabled ? "关闭自动续播" : "开启自动续播",
        type: "default",
        value: { action: "toggle_automation", flag: "autoDjEnabled" },
      }),
      callbackButton({
        elementId: "btn_auto_quiet",
        label: s.quietHoursEnabled ? "关闭午休静音" : "开启午休静音",
        type: "default",
        value: { action: "toggle_automation", flag: "quietHoursEnabled" },
      }),
      callbackButton({
        elementId: "btn_auto_pause",
        label: s.autoPauseEnabled ? "关闭下班停播" : "开启下班停播",
        type: "default",
        value: { action: "toggle_automation", flag: "autoPauseEnabled" },
      }),
    ]),
    actionButtonRow([
      callbackButton({
        elementId: "btn_auto_overtime",
        label: reply.autoPauseSkippedToday ? "恢复今晚下班停播" : "🌙 今晚加班（跳过今日停播）",
        type: "primary",
        value: { action: "toggle_automation", flag: "skipTodayAutoPause" },
      }),
      callbackButton({
        elementId: "btn_show_help",
        label: "主菜单",
        type: "default",
        value: { action: "show_help" },
      }),
    ]),
  );

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "purple",
      title: {
        tag: "plain_text",
        content: "⏰ 办公自动化控制",
      },
      subtitle: {
        tag: "plain_text",
        content: "管理员可在此一键切换（完整时段配置请前往 Web 控制台）",
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}

export function buildStatusCard(
  reply: Extract<JukeboxReply, { kind: "status" }>,
): FeishuCard2 {
  const spotifyBadge = reply.spotifySyncStatus === "fresh"
    ? "🟢"
    : reply.spotifySyncStatus === "stale"
      ? "🟡"
      : "🔴";
  const botBadge = reply.botConnected ? "🟢" : (reply.botReconnecting ? "🟡" : "🔴");
  const lines = [
    `${spotifyBadge} **Spotify 同步**：${escapeMarkdown(reply.spotifySyncLabel)}（最后同步：${escapeMarkdown(reply.lastSyncText)}）`,
    ...(reply.nextRetryOrCheckText ? [`ℹ️ ${escapeMarkdown(reply.nextRetryOrCheckText)}`] : []),
    `${botBadge} **${escapeMarkdown(reply.platformLabel)}长连接**：${escapeMarkdown(reply.botStatusLabel)} · 积压 ${reply.queuedMessages} · 已丢弃 ${reply.droppedMessages}`,
    `🛡️ **点歌策略**：重复窗口 ${reply.duplicateWindowMinutes} 分钟 · 切歌投票 ${reply.skipVoteThreshold} 人 · 切歌冷却 ${reply.skipCooldownSeconds} 秒`,
  ];

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: reply.spotifySyncStatus === "fresh" && reply.botConnected ? "green" : "orange",
      title: {
        tag: "plain_text",
        content: "📡 办公唱机运行状态",
      },
    },
    body: {
      direction: "vertical",
      elements: [
        { tag: "markdown", content: lines.join("\n") },
        { tag: "hr" },
        actionButtonRow([
          callbackButton({
            elementId: "btn_refresh_status",
            label: "刷新状态",
            type: "primary",
            value: { action: "show_status" },
          }),
          callbackButton({
            elementId: "btn_show_devices",
            label: "播放设备",
            type: "default",
            value: { action: "show_devices" },
          }),
          callbackButton({
            elementId: "btn_show_auto",
            label: "办公自动化",
            type: "default",
            value: { action: "show_automation" },
          }),
          callbackButton({
            elementId: "btn_show_help",
            label: "主菜单",
            type: "default",
            value: { action: "show_help" },
          }),
        ]),
      ],
    },
  };
}

export function buildWelcomeCard(kind: "group_added" | "p2p_entered"): FeishuCard2 {
  const pinned = { pinned: "1" } as const;
  const intro = kind === "group_added"
    ? "大家好！我是 **OfficeSpin 办公唱机**，现在可以在群里一起点歌啦 🎶\n\n• 群里直接 `@我 歌名 歌手` 或粘贴 8 大音乐平台链接点歌\n• 看到同事发的歌，引用消息 `@我 点歌` 也能直接入队\n• 建议管理员将本卡或「实时电台大屏」置顶，随时搜歌不刷屏"
    : "欢迎使用 **OfficeSpin 办公唱机** 🎶\n\n• 私聊直接发歌名、歌手或 8 大平台分享链接即可点歌\n• 下方输入框和按钮可随时查队列、看歌词、切歌或一键放氛围歌单";

  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template: "turquoise",
      title: {
        tag: "plain_text",
        content: kind === "group_added" ? "👋 办公唱机已入驻本群" : "👋 欢迎使用办公唱机",
      },
      subtitle: {
        tag: "plain_text",
        content: "可置顶本卡片，点按或搜歌将新发结果卡而不覆盖欢迎卡",
      },
    },
    body: {
      direction: "vertical",
      elements: [
        { tag: "markdown", content: intro },
        { tag: "hr" },
        inlineSearchForm(true),
        { tag: "hr" },
        actionButtonRow([
          callbackButton({
            elementId: "btn_show_radio",
            label: "📻 打开实时电台大屏",
            type: "primary",
            value: { action: "show_radio", ...pinned },
          }),
          callbackButton({
            elementId: "btn_show_current",
            label: "当前播放",
            type: "default",
            value: { action: "show_current", ...pinned },
          }),
          callbackButton({
            elementId: "btn_show_queue",
            label: "查看队列",
            type: "default",
            value: { action: "show_queue", ...pinned },
          }),
          callbackButton({
            elementId: "btn_leaderboard",
            label: "点歌榜",
            type: "default",
            value: { action: "show_leaderboard", ...pinned },
          }),
        ]),
        { tag: "hr" },
        { tag: "markdown", content: "**✨ 一键氛围歌单（自动入队 3 首）：**" },
        moodPresetButtonRow(true),
        moodPresetSelectElement(true),
      ],
    },
  };
}

export function buildCancelledCard(text: string): FeishuCard2 {
  return buildNoticeCard("已取消选歌", text, "grey");
}

export function buildProcessingCard(text = "正在处理请求，请稍候..."): FeishuCard2 {
  return buildNoticeCard("⏳ 处理中", text, "wathet");
}

export function buildSearchingCard(query: string): FeishuCard2 {
  return buildNoticeCard(
    "🔎 正在搜歌…",
    `正在为您检索“${truncateText(query, 48)}”，请稍候…`,
    "wathet",
  );
}

export function buildNoticeCard(
  title: string,
  text: string,
  template: FeishuCardHeaderTemplate = "blue",
): FeishuCard2 {
  return {
    schema: "2.0",
    config: { update_multi: true },
    header: {
      template,
      title: {
        tag: "plain_text",
        content: truncateText(title, 64),
      },
    },
    body: {
      direction: "vertical",
      elements: [
        {
          tag: "markdown",
          content: escapeMarkdown(text),
        },
      ],
    },
  };
}

export function toFeishuOutboundReply(
  reply: JukeboxReply,
  coverImageKeys?: CoverImageKeyMap,
): FeishuOutboundReply {
  switch (reply.kind) {
    case "search_results":
      return {
        kind: "card",
        card: buildSearchResultsCard(reply, coverImageKeys),
        fallbackText: reply.text,
      };
    case "queued":
      return {
        kind: "card",
        card: buildQueuedCard(reply, undefined, coverImageKeys),
        fallbackText: reply.text,
      };
    case "batch_queued":
      return {
        kind: "card",
        card: buildBatchQueuedCard(reply, coverImageKeys),
        fallbackText: reply.text,
      };
    case "queue":
      return { kind: "card", card: buildQueueCard(reply), fallbackText: reply.text };
    case "current":
      return {
        kind: "card",
        card: buildCurrentCard(reply, coverImageKeys),
        fallbackText: reply.text,
      };
    case "radio":
      return {
        kind: "card",
        card: buildLiveRadioCard(reply, coverImageKeys),
        fallbackText: reply.text,
      };
    case "lyrics":
      return {
        kind: "card",
        card: buildLyricsCard(reply),
        fallbackText: reply.text,
      };
    case "devices":
      return {
        kind: "card",
        card: buildDevicesCard(reply),
        fallbackText: reply.text,
      };
    case "automation":
      return {
        kind: "card",
        card: buildAutomationCard(reply),
        fallbackText: reply.text,
      };
    case "status":
      return {
        kind: "card",
        card: buildStatusCard(reply),
        fallbackText: reply.text,
      };
    case "skip_vote":
      return {
        kind: "card",
        card: buildSkipVoteCard(reply),
        fallbackText: reply.text,
      };
    case "mine":
      return { kind: "card", card: buildMineCard(reply), fallbackText: reply.text };
    case "leaderboard":
      return { kind: "card", card: buildLeaderboardCard(reply), fallbackText: reply.text };
    case "help":
      return { kind: "card", card: buildHelpCard(reply), fallbackText: reply.text };
    case "skipped":
    case "cancelled":
    case "error":
    case "text":
      return { kind: "text", text: reply.text };
  }
}

function inlineSearchForm(pinned = false): Record<string, unknown> {
  return {
    tag: "form",
    name: "search_form",
    elements: [
      {
        tag: "column_set",
        flex_mode: "none",
        horizontal_spacing: "8px",
        horizontal_align: "left",
        columns: [
          {
            tag: "column",
            width: "weighted",
            weight: 4,
            vertical_align: "center",
            elements: [
              {
                tag: "input",
                name: "query",
                element_id: "in_search_query",
                placeholder: {
                  tag: "plain_text",
                  content: "输入歌名/歌手或链接，直接搜歌…",
                },
                width: "fill",
              },
            ],
          },
          {
            tag: "column",
            width: "auto",
            vertical_align: "center",
            elements: [
              {
                tag: "button",
                element_id: "btn_form_search",
                name: "submit_search",
                form_action_type: "submit",
                type: "primary",
                text: {
                  tag: "plain_text",
                  content: "搜歌",
                },
                behaviors: [
                  {
                    type: "callback",
                    value: {
                      action: "form_search",
                      ...(pinned ? { pinned: "1" } : {}),
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

function sourceSwitchButtons(rawQuery: string): Record<string, unknown>[] {
  const scoped = parseCatalogScopedQuery(rawQuery);
  const activeProvider: string = scoped?.provider ?? "spotify";
  const baseQuery = (scoped?.query ?? rawQuery).trim();
  if (!baseQuery || /^https?:\/\//i.test(baseQuery) || baseQuery.startsWith("spotify:")) {
    return [];
  }
  const safeQuery = truncateText(baseQuery, 120);
  const candidates: Array<{
    provider: "spotify" | "netease" | "qq" | "apple" | "kugou" | "kuwo";
    elementId: string;
    label: string;
  }> = [
    { provider: "spotify", elementId: "btn_src_spotify", label: "改搜Spotify" },
    { provider: "netease", elementId: "btn_src_netease", label: "改搜网易云" },
    { provider: "qq", elementId: "btn_src_qq", label: "改搜QQ音乐" },
    { provider: "apple", elementId: "btn_src_apple", label: "改搜Apple Music" },
    { provider: "kugou", elementId: "btn_src_kugou", label: "改搜酷狗" },
    { provider: "kuwo", elementId: "btn_src_kuwo", label: "改搜酷我" },
  ];
  return candidates
    .filter((entry) => entry.provider !== activeProvider)
    .map((entry) =>
      callbackButton({
        elementId: entry.elementId,
        label: entry.label,
        type: "default",
        value: {
          action: "switch_source",
          provider: entry.provider,
          query: safeQuery,
        },
      }),
    );
}

function sourceSwitchSelectElement(rawQuery: string): Record<string, unknown> | null {
  const scoped = parseCatalogScopedQuery(rawQuery);
  const activeProvider: string = scoped?.provider ?? "spotify";
  const baseQuery = (scoped?.query ?? rawQuery).trim();
  if (!baseQuery || /^https?:\/\//i.test(baseQuery) || baseQuery.startsWith("spotify:")) {
    return null;
  }
  const safeQuery = truncateText(baseQuery, 120);
  const allSources: Array<{ provider: FeishuSwitchSourceProvider; label: string }> = [
    { provider: "spotify", label: "Spotify" },
    { provider: "netease", label: "网易云音乐" },
    { provider: "qq", label: "QQ 音乐" },
    { provider: "apple", label: "Apple Music" },
    { provider: "kugou", label: "酷狗音乐" },
    { provider: "kuwo", label: "酷我音乐" },
    { provider: "bilibili", label: "B站音频 / Bilibili" },
    { provider: "youtube", label: "YouTube Music" },
  ];
  const options = allSources
    .filter((entry) => entry.provider !== activeProvider)
    .map((entry) => ({
      text: { tag: "plain_text", content: `切换到 ${entry.label}` },
      value: entry.provider,
    }));
  if (options.length === 0) return null;
  return {
    tag: "select_static",
    element_id: "sel_switch_src",
    placeholder: {
      tag: "plain_text",
      content: "🌐 更多音乐平台（含 B站 / YouTube Music）…",
    },
    options,
    behaviors: [
      {
        type: "callback",
        value: {
          action: "switch_source",
          query: safeQuery,
        },
      },
    ],
  };
}

export function coverImageUrlForItem(item: SpotifyPlayableItem | null | undefined): string | null {
  if (!item || !("artists" in item)) return null;
  const images = item.album?.images;
  if (!images || images.length === 0) return null;
  // Prefer a small/medium thumbnail (~64-300px) to keep uploads fast.
  const sorted = [...images]
    .filter((image) => typeof image.url === "string" && image.url.trim().length > 0)
    .sort((left, right) => (left.width ?? 640) - (right.width ?? 640));
  const medium = sorted.find((image) => (image.width ?? 300) >= 64);
  return (medium ?? sorted[0])?.url ?? null;
}

function coverImgElement(
  imageUrl: string | null,
  alt: string,
  coverImageKeys: CoverImageKeyMap | undefined,
  size: "tiny" | "small",
): Record<string, unknown> | null {
  if (!imageUrl || !coverImageKeys) return null;
  const imgKey = coverImageKeys.get(imageUrl);
  if (!imgKey) return null;
  return {
    tag: "img",
    img_key: imgKey,
    alt: {
      tag: "plain_text",
      content: truncateText(alt, 40),
    },
    scale_type: "crop_center",
    size,
    corner_radius: size === "tiny" ? "6px" : "8px",
  };
}

function callbackButton(options: {
  elementId: string;
  label: string;
  type: "primary" | "default" | "danger";
  value: Record<string, string>;
  confirm?: {
    title: string;
    text: string;
  };
}): Record<string, unknown> {
  const button: Record<string, unknown> = {
    tag: "button",
    element_id: options.elementId,
    text: {
      tag: "plain_text",
      content: options.label,
    },
    type: options.type,
    behaviors: [
      {
        type: "callback",
        value: options.value,
      },
    ],
  };
  if (options.confirm) {
    button.confirm = {
      title: {
        tag: "plain_text",
        content: options.confirm.title,
      },
      text: {
        tag: "plain_text",
        content: options.confirm.text,
      },
    };
  }
  return button;
}

function moodPresetButtonRow(pinned = false): Record<string, unknown> {
  const presets = [
    { elementId: "btn_mood_1", label: "🎧 轻音乐", mood: "轻音乐" },
    { elementId: "btn_mood_2", label: "☕ 午休歌单", mood: "午休歌单" },
    { elementId: "btn_mood_3", label: "⚡ 提神歌单", mood: "提神歌单" },
    { elementId: "btn_mood_4", label: "🎵 华语经典", mood: "华语经典" },
  ];
  return actionButtonRow(
    presets.map((preset) =>
      callbackButton({
        elementId: preset.elementId,
        label: preset.label,
        type: "default",
        value: {
          action: "queue_mood",
          mood: preset.mood,
          ...(pinned ? { pinned: "1" } : {}),
        },
      }),
    ),
  );
}

function moodPresetSelectElement(pinned = false): Record<string, unknown> {
  const allMoods = [
    { label: "🎧 轻音乐（Lo-Fi / 学习）", value: "轻音乐" },
    { label: "🎹 纯音乐（钢琴 / 轻柔）", value: "纯音乐" },
    { label: "📼 Lo-Fi 专注", value: "lofi" },
    { label: "☕ 午休歌单（放松）", value: "午休歌单" },
    { label: "🧠 专注歌单（深度工作）", value: "专注歌单" },
    { label: "💻 工作歌单（办公节奏）", value: "工作歌单" },
    { label: "⚡ 提神歌单（午后活力）", value: "提神歌单" },
    { label: "🌇 下班歌单（City Pop）", value: "下班歌单" },
    { label: "🎵 华语经典（怀旧）", value: "华语经典" },
    { label: "🎷 爵士歌单（Smooth Jazz）", value: "爵士歌单" },
    { label: "🧋 咖啡馆氛围", value: "咖啡馆" },
  ];
  return {
    tag: "select_static",
    element_id: "sel_mood_all",
    placeholder: {
      tag: "plain_text",
      content: "✨ 更多全部 11 种办公氛围歌单…",
    },
    options: allMoods.map((entry) => ({
      text: { tag: "plain_text", content: entry.label },
      value: entry.value,
    })),
    behaviors: [
      {
        type: "callback",
        value: {
          action: "queue_mood",
          ...(pinned ? { pinned: "1" } : {}),
        },
      },
    ],
  };
}

function volumePresetSelectElement(): Record<string, unknown> {
  const presets = [
    { label: "🔇 静音（0%）", value: "0" },
    { label: "🔈 低音量（20%）", value: "20" },
    { label: "🔉 适中（35%）", value: "35" },
    { label: "🔊 偏大（55%）", value: "55" },
    { label: "📢 派对（75%）", value: "75" },
  ];
  return {
    tag: "select_static",
    element_id: "sel_vol_preset",
    placeholder: {
      tag: "plain_text",
      content: "🎚️ 快速设定音量档位（管理员）…",
    },
    options: presets.map((entry) => ({
      text: { tag: "plain_text", content: entry.label },
      value: entry.value,
    })),
    behaviors: [
      {
        type: "callback",
        value: { action: "set_volume" },
      },
    ],
  };
}

function collapsiblePanel(
  title: string,
  elements: Record<string, unknown>[],
  expanded = false,
): Record<string, unknown> {
  return {
    tag: "collapsible_panel",
    expanded,
    border: { color: "grey", corner_radius: "6px" },
    header: {
      title: {
        tag: "plain_text",
        content: truncateText(title, 60),
      },
    },
    elements,
  };
}

function simpleTable(
  columns: ReadonlyArray<{ name: string; displayName: string; width?: string }>,
  rows: ReadonlyArray<Record<string, string>>,
): Record<string, unknown> {
  return {
    tag: "table",
    page_size: Math.min(10, Math.max(1, rows.length)),
    row_height: "low",
    header_style: {
      text_align: "left",
      text_size: "normal",
      background_style: "grey",
      bold: true,
    },
    columns: columns.map((column) => ({
      name: column.name,
      display_name: column.displayName,
      data_type: "text",
      width: column.width ?? "auto",
    })),
    rows: rows.map((row) => ({ ...row })),
  };
}

function actionButtonRow(buttons: Record<string, unknown>[]): Record<string, unknown> {
  return {
    tag: "column_set",
    flex_mode: "none",
    horizontal_spacing: "8px",
    horizontal_align: "left",
    columns: buttons.map((button) => ({
      tag: "column",
      width: "auto",
      vertical_align: "center",
      elements: [button],
    })),
  };
}

function feishuTrackLabel(item: SpotifyPlayableItem): string {
  if ("artists" in item) {
    return `${item.name} — ${formatChineseArtistsList(item.artists)}`;
  }
  return `${item.name} — ${item.show?.name ?? "播客"}`;
}

function renderProgressBar(progressMs: number, durationMs: number, width = 12): string {
  const safeDuration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1;
  const safeProgress = Math.min(safeDuration, Math.max(0, Number.isFinite(progressMs) ? progressMs : 0));
  const ratio = safeProgress / safeDuration;
  const position = Math.min(width - 1, Math.max(0, Math.round(ratio * (width - 1))));
  return `${"━".repeat(position)}●${"─".repeat(width - 1 - position)}`;
}

function formatWaitLabel(milliseconds: number): string {
  if (milliseconds < 60_000) return "不到 1 分钟后";
  return `约 ${Math.ceil(milliseconds / 60_000)} 分钟后`;
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_~[\]<>])/g, "\\$1");
}

function safeSpotifyUrl(url: string | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed.startsWith("https://open.spotify.com/")) return null;
  if (/[\s()[\]<>]/.test(trimmed)) return null;
  return trimmed;
}

function markdownTrackTitle(name: string, externalUrl?: string): string {
  const safeName = escapeMarkdown(name);
  const url = safeSpotifyUrl(externalUrl);
  return url ? `[${safeName}](${url})` : safeName;
}

function spotifyExternalLinkLine(externalUrl?: string): string | null {
  const url = safeSpotifyUrl(externalUrl);
  return url ? `🔗 [在 Spotify 中查看](${url})` : null;
}

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

export interface DailySummaryCardInput {
  totalRequests: number;
  topTracks: ReadonlyArray<{
    trackName: string;
    artists: string;
    count: number;
  }>;
  topRequesters: ReadonlyArray<{
    requestedByName: string;
    count: number;
  }>;
}

export function formatDailySummaryMarkdown(
  summary: DailySummaryCardInput,
  dateLabel: string,
): string {
  const lines = [
    `🌇 **今日办公室点歌总结（${dateLabel}）**`,
    `今日共收到 **${summary.totalRequests}** 次点歌，辛苦一天啦！`,
  ];
  if (summary.topTracks.length > 0) {
    lines.push("", "🔥 **今日热门单曲**");
    summary.topTracks.slice(0, 3).forEach((entry, index) => {
      lines.push(`${index + 1}. ${entry.trackName} — ${formatChineseArtistsList(entry.artists)}（${entry.count} 次）`);
    });
  }
  if (summary.topRequesters.length > 0) {
    lines.push("", "👑 **今日麦霸榜单**");
    summary.topRequesters.slice(0, 3).forEach((entry, index) => {
      lines.push(`${index + 1}. ${entry.requestedByName}（${entry.count} 首）`);
    });
  }
  lines.push("", "🌙 办公唱机已准备下班休眠，明天见！");
  return lines.join("\n");
}

export function buildDailySummaryCard(
  summary: DailySummaryCardInput,
  dateLabel: string,
): FeishuCard2 {
  const elements: Record<string, unknown>[] = [
    {
      tag: "markdown",
      content: `今日共点歌 **${summary.totalRequests}** 次，谢谢大家今天的音乐陪伴！`,
    },
  ];
  if (summary.topTracks.length > 0) {
    elements.push({ tag: "hr" });
    const trackLines = summary.topTracks.slice(0, 3).map((entry, index) => (
      `**${index + 1}. ${escapeMarkdown(entry.trackName)}** — ${escapeMarkdown(formatChineseArtistsList(entry.artists))}（${entry.count} 次）`
    ));
    elements.push({
      tag: "markdown",
      content: `🔥 **今日热门单曲**\n${trackLines.join("\n")}`,
    });
  }
  if (summary.topRequesters.length > 0) {
    elements.push({ tag: "hr" });
    const userLines = summary.topRequesters.slice(0, 3).map((entry, index) => (
      `${index + 1}. **${escapeMarkdown(entry.requestedByName)}** · ${entry.count} 首`
    ));
    elements.push({
      tag: "markdown",
      content: `👑 **今日麦霸榜单**\n${userLines.join("\n")}`,
    });
  }
  elements.push({ tag: "hr" });
  elements.push({
    tag: "markdown",
    content: "<font color='grey'>🌙 办公唱机已进入下班休眠，明天继续一起听歌！</font>",
  });

  return {
    schema: "2.0",
    config: {
      update_multi: true,
    },
    header: {
      template: "orange",
      title: {
        tag: "plain_text",
        content: `🌇 今日办公室点歌总结 · ${dateLabel}`,
      },
      subtitle: {
        tag: "plain_text",
        content: `共 ${summary.totalRequests} 次点播`,
      },
    },
    body: {
      direction: "vertical",
      elements,
    },
  };
}
