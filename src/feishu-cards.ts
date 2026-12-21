import type { JukeboxReply } from "./jukebox-reply.js";
import { formatDuration, trackLabel } from "./jukebox-service.js";
import { providerLabel } from "./music-catalog-router.js";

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
  | { action: "show_queue" }
  | { action: "refresh_queue" }
  | { action: "show_current" }
  | { action: "refresh_current" }
  | { action: "show_leaderboard" }
  | { action: "skip_track" };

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

export function parseFeishuCardAction(rawValue: unknown): FeishuCardAction | null {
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
    case "show_queue":
    case "refresh_queue":
    case "show_current":
    case "refresh_current":
    case "show_leaderboard":
    case "skip_track":
      return { action };
    default:
      return null;
  }
}

export function buildSearchResultsCard(
  reply: Extract<JukeboxReply, { kind: "search_results" }>,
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
    const artists = track.artists.map((artist) => artist.name).join("、") || "未知歌手";
    const album = track.album?.name ?? "未知专辑";
    const duration = formatDuration(track.duration_ms);
    const source = track.catalog_source
      ? ` · ${providerLabel(track.catalog_source.provider)}`
      : "";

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
      ],
    });
  });

  const footerColumns: Record<string, unknown>[] = [
    {
      tag: "column",
      width: "weighted",
      weight: 4,
      vertical_align: "center",
      elements: [
        {
          tag: "markdown",
          content: `点击「加入队列」将排在当前歌曲后播放（也可在 ${reply.expiresInMinutes} 分钟内回复序号）。`,
        },
      ],
    },
  ];
  if (totalTracks > pageSize) {
    const nextPage = page === 0 ? 1 : 0;
    footerColumns.push({
      tag: "column",
      width: "auto",
      vertical_align: "center",
      elements: [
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
      ],
    });
  }
  footerColumns.push({
    tag: "column",
    width: "auto",
    vertical_align: "center",
    elements: [
      callbackButton({
        elementId: "btn_cancel_search",
        label: "取消",
        type: "default",
        value: {
          action: "cancel_search",
          sessionId: reply.sessionId,
        },
      }),
    ],
  });

  elements.push({ tag: "hr" });
  elements.push({
    tag: "column_set",
    flex_mode: "none",
    horizontal_spacing: "8px",
    horizontal_align: "left",
    columns: footerColumns,
  });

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

export function buildQueuedCard(
  reply: Extract<JukeboxReply, { kind: "queued" }>,
  operatorName?: string,
): FeishuCard2 {
  const artists = reply.track.artists.map((artist) => artist.name).join("、") || "未知歌手";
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
        {
          tag: "markdown",
          content: lines.join("\n"),
        },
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
        ]),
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
      `**正在播放**：${escapeMarkdown(trackLabel(reply.currentlyPlaying))}${escapeMarkdown(requesterSuffix)}`,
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
      lines.push(`${entry.position}. ${escapeMarkdown(trackLabel(entry.item))}${escapeMarkdown(suffix)}`);
    }
    if (reply.totalUpcoming > reply.upcoming.length) {
      lines.push(`…另有 ${reply.totalUpcoming - reply.upcoming.length} 首`);
    }
  }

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
      elements: [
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
        ]),
      ],
    },
  };
}

export function buildCurrentCard(
  reply: Extract<JukeboxReply, { kind: "current" }>,
): FeishuCard2 {
  const playback = reply.playback;
  let bodyContent = "当前没有检测到正在播放的曲目。";
  let title = "🎵 当前播放";
  let template: FeishuCardHeaderTemplate = "grey";

  if (playback?.item) {
    const isPlaying = playback.is_playing;
    title = isPlaying ? "▶️ 正在播放" : "⏸️ 已暂停";
    template = isPlaying ? "turquoise" : "orange";
    const progress = `${formatDuration(playback.progress_ms ?? 0)} / ${formatDuration(playback.item.duration_ms)}`;
    const spotifyLink = spotifyExternalLinkLine(playback.item.external_urls?.spotify);
    const lines = [
      `**${escapeMarkdown(trackLabel(playback.item))}**`,
      `⏱️ 进度：${progress}`,
      `🔈 设备：${escapeMarkdown(playback.device?.name ?? "未知设备")}`,
    ];
    if (reply.requestedByName) {
      lines.push(`🙋 点歌人：${escapeMarkdown(reply.requestedByName)}`);
    }
    if (spotifyLink) {
      lines.push(spotifyLink);
    }
    bodyContent = lines.join("\n");
  }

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
      elements: [
        {
          tag: "markdown",
          content: bodyContent,
        },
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
        ]),
      ],
    },
  };
}

export function buildHelpCard(
  reply: Extract<JukeboxReply, { kind: "help" }>,
): FeishuCard2 {
  const lines = [
    "• **直接搜歌**：`@机器人 晴天 周杰伦`（也支持 `点歌` / `搜歌` + 关键词）",
    "• **多源搜歌**：`点歌 网易云 歌名` / `点歌 QQ音乐 歌名`",
    "• **单曲链接**：直接发送 Spotify、网易云或 QQ 音乐单曲链接",
    "• **常用命令**：`当前` / `队列` / `切歌` / `我的点歌` / `点歌榜` / `状态` / `设备`",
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
        content: "直接 @机器人 歌名 即可弹出选歌卡片",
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
            elementId: "btn_skip_track",
            label: "切歌",
            type: "default",
            value: { action: "skip_track" },
            confirm: SKIP_CONFIRM_DIALOG,
          }),
        ]),
      ],
    },
  };
}

export function buildMineCard(
  reply: Extract<JukeboxReply, { kind: "mine" }>,
): FeishuCard2 {
  const lines: string[] = ["**最近点过：**"];
  if (reply.recentRequests.length === 0) {
    lines.push("（暂无记录）");
  } else {
    reply.recentRequests.forEach((record, index) => {
      lines.push(
        `${index + 1}. ${escapeMarkdown(record.trackName)} — ${escapeMarkdown(record.artists || "未知歌手")}`,
      );
    });
  }

  lines.push("", "**正在排队：**");
  if (reply.queueUnavailable) {
    lines.push("排队信息暂不可用。");
  } else if (reply.queuedMatches.length === 0) {
    lines.push("暂无可可靠匹配的点歌。");
  } else {
    for (const match of reply.queuedMatches) {
      const wait = match.estimatedWaitMs === null
        ? "等待时间暂不可用"
        : formatWaitLabel(match.estimatedWaitMs);
      lines.push(
        `第 ${match.position} 首 · ${escapeMarkdown(trackLabel(match.item))} · ${wait}`,
      );
    }
  }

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
      elements: [
        {
          tag: "markdown",
          content: lines.join("\n"),
        },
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

export function buildLeaderboardCard(
  reply: Extract<JukeboxReply, { kind: "leaderboard" }>,
): FeishuCard2 {
  const lines: string[] = [];
  if (reply.totalRequests === 0) {
    lines.push("最近 24 小时暂无点歌记录，快 `@机器人 歌名` 点第一首歌吧！");
  } else {
    lines.push("**🔥 热门曲目**");
    reply.topTracks.forEach((entry, index) => {
      lines.push(
        `${index + 1}. **${escapeMarkdown(entry.trackName)}** — ${escapeMarkdown(entry.artists || "未知歌手")}（${entry.count} 次）`,
      );
    });
    if (reply.topRequesters.length > 0) {
      lines.push("", "**🌟 点歌达人**");
      reply.topRequesters.forEach((entry, index) => {
        lines.push(`${index + 1}. ${escapeMarkdown(entry.requestedByName)}（${entry.count} 首）`);
      });
    }
  }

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
      elements: [
        {
          tag: "markdown",
          content: lines.join("\n"),
        },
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

export function toFeishuOutboundReply(reply: JukeboxReply): FeishuOutboundReply {
  switch (reply.kind) {
    case "search_results":
      return { kind: "card", card: buildSearchResultsCard(reply), fallbackText: reply.text };
    case "queued":
      return { kind: "card", card: buildQueuedCard(reply), fallbackText: reply.text };
    case "queue":
      return { kind: "card", card: buildQueueCard(reply), fallbackText: reply.text };
    case "current":
      return { kind: "card", card: buildCurrentCard(reply), fallbackText: reply.text };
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
