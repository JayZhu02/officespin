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

export type FeishuCardAction =
  | { action: "select_track"; sessionId: string; index: number }
  | { action: "page_search"; sessionId: string; page: number }
  | { action: "cancel_search"; sessionId: string }
  | { action: "form_search"; query: string }
  | {
      action: "switch_source";
      provider: "spotify" | "netease" | "qq" | "apple" | "kugou" | "kuwo";
      query: string;
    }
  | { action: "queue_uri"; uri: string }
  | { action: "toggle_playback"; target: "play" | "pause" }
  | { action: "adjust_volume"; delta: number }
  | { action: "show_queue" }
  | { action: "refresh_queue" }
  | { action: "show_current" }
  | { action: "refresh_current" }
  | { action: "show_leaderboard" }
  | { action: "random_pick" }
  | { action: "queue_mood"; mood: string }
  | { action: "skip_track" };

export type CoverImageKeyMap = ReadonlyMap<string, string>;

const SKIP_CONFIRM_DIALOG = {
  title: "确认切歌？",
  text: "将立即切到下一首，所有人都能听到变化。",
} as const;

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
}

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
      return { action: "select_track", sessionId, index: parsedIndex };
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
      return { action: "page_search", sessionId, page: parsedPage };
    }
    case "cancel_search": {
      const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
      if (!sessionId) return null;
      return { action: "cancel_search", sessionId };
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
      return { action: "form_search", query };
    }
    case "switch_source": {
      const provider = typeof record.provider === "string" ? record.provider.trim() : "";
      const query = typeof record.query === "string" ? record.query.trim() : "";
      if (
        (
          provider !== "spotify"
          && provider !== "netease"
          && provider !== "qq"
          && provider !== "apple"
          && provider !== "kugou"
          && provider !== "kuwo"
        )
        || !query
        || query.length > 160
      ) {
        return null;
      }
      return { action: "switch_source", provider, query };
    }
    case "queue_uri": {
      const uri = typeof record.uri === "string" ? record.uri.trim() : "";
      if (!uri.startsWith("spotify:track:") || uri.length > 120) return null;
      return { action: "queue_uri", uri };
    }
    case "toggle_playback": {
      const target = typeof record.target === "string" ? record.target.trim() : "";
      if (target !== "play" && target !== "pause") return null;
      return { action: "toggle_playback", target };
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
      return { action: "adjust_volume", delta: parsedDelta };
    }
    case "queue_mood": {
      const mood = typeof record.mood === "string" ? record.mood.trim() : "";
      if (!mood || mood.length > 24) return null;
      return { action: "queue_mood", mood };
    }
    case "show_queue":
    case "refresh_queue":
    case "show_current":
    case "refresh_current":
    case "show_leaderboard":
    case "random_pick":
    case "skip_track":
      return { action };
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
    case "current": {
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

export function buildNowPlayingAnnouncementCard(
  item: SpotifyPlayableItem,
  requestedByName: string,
  coverImageKeys?: CoverImageKeyMap,
): FeishuCard2 {
  const spotifyLink = spotifyExternalLinkLine(item.external_urls?.spotify);
  const lines = [
    `**${escapeMarkdown(feishuTrackLabel(item))}**`,
    `🙋 点歌人：${escapeMarkdown(requestedByName)}`,
  ];
  if (spotifyLink) lines.push(spotifyLink);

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
            elementId: "btn_skip_track",
            label: "切歌",
            type: "default",
            value: { action: "skip_track" },
            confirm: SKIP_CONFIRM_DIALOG,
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

  if (reply.upcoming.length === 0) {
    lines.push("（队列为空）");
  } else {
    for (const entry of reply.upcoming) {
      const details = [
        entry.requestedByName ? `由 ${entry.requestedByName} 点` : null,
        entry.estimatedWaitMs === null ? null : formatWaitLabel(entry.estimatedWaitMs),
      ].filter((value): value is string => Boolean(value));
      const suffix = details.length > 0 ? ` · ${details.join(" · ")}` : "";
      lines.push(`${entry.position}. ${escapeMarkdown(feishuTrackLabel(entry.item))}${escapeMarkdown(suffix)}`);
    }
    if (reply.totalUpcoming > reply.upcoming.length) {
      lines.push(`…另有 ${reply.totalUpcoming - reply.upcoming.length} 首`);
    }
  }

  const queueElements: Record<string, unknown>[] = [
    {
      tag: "markdown",
      content: lines.join("\n"),
    },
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
        label: "切歌",
        type: "primary",
        value: { action: "skip_track" },
        confirm: SKIP_CONFIRM_DIALOG,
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
    ]),
  ];

  if (reply.upcoming.length === 0) {
    queueElements.push(
      { tag: "hr" },
      { tag: "markdown", content: "**✨ 队列空着？一键氛围歌单（入队 3 首）：**" },
      moodPresetButtonRow(),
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
        label: "切歌",
        type: "primary",
        value: { action: "skip_track" },
        confirm: SKIP_CONFIRM_DIALOG,
      }),
      callbackButton({
        elementId: "btn_show_queue",
        label: "查看队列",
        type: "default",
        value: { action: "show_queue" },
      }),
      callbackButton({
        elementId: "btn_leaderboard",
        label: "点歌榜",
        type: "default",
        value: { action: "show_leaderboard" },
      }),
    ]),
  ];

  if (playback?.item) {
    elements.push(
      actionButtonRow([
        callbackButton({
          elementId: "btn_toggle_play",
          label: isPlaying ? "暂停（管理员）" : "继续（管理员）",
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
    "• **单曲链接**：直接发 Spotify / 网易云 / QQ / Apple Music / 酷狗 / 酷我 / B站 / YouTube 链接",
    "• **歌单批量**：`来点轻音乐` / `午休歌单` / `歌单 <Spotify 歌单链接>`（一次入队 3 首）",
    "• **常用命令**：`当前` / `队列` / `切歌` / `我的点歌` / `点歌榜` / `随机` / `状态`",
  ];
  if (reply.isAdmin) {
    lines.push("• **管理员命令**：`暂停` / `继续` / `音量 35`");
  }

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
        content: "可置顶本卡片，直接在下方输入歌名搜歌点播",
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
        inlineSearchForm(),
        { tag: "hr" },
        actionButtonRow([
          callbackButton({
            elementId: "btn_show_current",
            label: "当前播放",
            type: "primary",
            value: { action: "show_current" },
          }),
          callbackButton({
            elementId: "btn_show_queue",
            label: "查看队列",
            type: "default",
            value: { action: "show_queue" },
          }),
          callbackButton({
            elementId: "btn_leaderboard",
            label: "点歌榜",
            type: "default",
            value: { action: "show_leaderboard" },
          }),
          callbackButton({
            elementId: "btn_random_pick",
            label: "随机一首",
            type: "default",
            value: { action: "random_pick" },
          }),
          callbackButton({
            elementId: "btn_skip_track",
            label: "切歌",
            type: "default",
            value: { action: "skip_track" },
            confirm: SKIP_CONFIRM_DIALOG,
          }),
        ]),
        { tag: "hr" },
        { tag: "markdown", content: "**✨ 一键氛围歌单（自动入队 3 首）：**" },
        moodPresetButtonRow(),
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

export function buildLeaderboardCard(
  reply: Extract<JukeboxReply, { kind: "leaderboard" }>,
): FeishuCard2 {
  const elements: Record<string, unknown>[] = [];
  if (reply.totalRequests === 0) {
    elements.push({
      tag: "markdown",
      content: "最近 24 小时暂无点歌记录，快 `@机器人 歌名` 或在下方输入框点第一首歌吧！",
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
      const requesterLines = ["**🌟 点歌达人**"];
      reply.topRequesters.forEach((entry, index) => {
        requesterLines.push(`${index + 1}. ${escapeMarkdown(entry.requestedByName)}（${entry.count} 首）`);
      });
      elements.push({ tag: "hr" }, { tag: "markdown", content: requesterLines.join("\n") });
    }
  }

  elements.push(
    { tag: "hr" },
    actionButtonRow([
      callbackButton({
        elementId: "btn_refresh_board",
        label: "刷新榜单",
        type: "default",
        value: { action: "show_leaderboard" },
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
          ? `最近 24 小时共点歌 ${reply.totalRequests} 次`
          : "最近 24 小时统计",
      },
    },
    body: {
      direction: "vertical",
      elements,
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
    case "mine":
      return { kind: "card", card: buildMineCard(reply), fallbackText: reply.text };
    case "leaderboard":
      return { kind: "card", card: buildLeaderboardCard(reply), fallbackText: reply.text };
    case "help":
      return { kind: "card", card: buildHelpCard(reply), fallbackText: reply.text };
    case "skipped":
    case "skip_vote":
    case "cancelled":
    case "error":
    case "text":
      return { kind: "text", text: reply.text };
  }
}

function inlineSearchForm(): Record<string, unknown> {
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

function coverImageUrlForItem(item: SpotifyPlayableItem | null | undefined): string | null {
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

function moodPresetButtonRow(): Record<string, unknown> {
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
        },
      }),
    ),
  );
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
