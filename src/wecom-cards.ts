import { randomUUID } from "node:crypto";
import type { TemplateCard } from "@wecom/aibot-node-sdk";

import { formatChineseArtistsList } from "./chinese-music-matching.js";
import type { JukeboxReply } from "./jukebox-reply.js";
import { formatDuration, trackLabel } from "./jukebox-service.js";
import { providerLabel } from "./music-catalog-router.js";
import { toWeComOutboundReply } from "./wecom-replies.js";

export type WeComOutboundReply =
  | string
  | {
      kind: "card";
      card: TemplateCard;
      fallbackText: string;
    };

export type WeComCardAction =
  | { action: "select_track"; sessionId: string; index: number }
  | { action: "page_search"; sessionId: string; page: number }
  | { action: "cancel_search"; sessionId: string }
  | { action: "show_queue" }
  | { action: "show_current" }
  | { action: "show_leaderboard" }
  | { action: "random_pick" }
  | { action: "queue_mood"; mood: string }
  | { action: "skip_track" }
  | { action: "confirm_skip" };

const ALLOWED_MOODS = new Set(["轻音乐", "午休歌单", "提神歌单", "华语经典"]);

export function parseWeComCardActionKey(rawKey: string | undefined): WeComCardAction | null {
  const key = rawKey?.trim() ?? "";
  if (!key) return null;

  if (key.startsWith("select:")) {
    const parts = key.split(":");
    const sessionId = parts[1]?.trim() ?? "";
    const index = Number(parts[2]);
    if (sessionId && Number.isInteger(index) && index >= 1 && index <= 10) {
      return { action: "select_track", sessionId, index };
    }
    return null;
  }

  if (key.startsWith("page:")) {
    const parts = key.split(":");
    const sessionId = parts[1]?.trim() ?? "";
    const page = Number(parts[2]);
    if (sessionId && Number.isInteger(page) && page >= 0 && page <= 1) {
      return { action: "page_search", sessionId, page };
    }
    return null;
  }

  if (key.startsWith("cancel:")) {
    const sessionId = key.slice("cancel:".length).trim();
    return sessionId ? { action: "cancel_search", sessionId } : null;
  }

  if (key.startsWith("mood:")) {
    const mood = key.slice("mood:".length).trim();
    return ALLOWED_MOODS.has(mood) ? { action: "queue_mood", mood } : null;
  }

  switch (key) {
    case "show_queue":
    case "show_current":
    case "show_leaderboard":
    case "random_pick":
    case "skip_track":
    case "confirm_skip":
      return { action: key };
    default:
      return null;
  }
}

export function buildWeComSearchCard(
  reply: Extract<JukeboxReply, { kind: "search_results" }>,
  taskId = makeTaskId("search"),
): TemplateCard {
  const pageSize = 5;
  const total = reply.tracks.length;
  const maxPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  const page = Math.min(Math.max(0, reply.page ?? 0), maxPage);
  const startIndex = page * pageSize;
  const visible = reply.tracks.slice(startIndex, startIndex + pageSize);
  const desc = total > pageSize
    ? `第 ${startIndex + 1}-${startIndex + visible.length} / 共 ${total} 条 · 点击立即加入队列`
    : "点击下方按钮立即加入播放队列（也可直接回复序号）";

  const footerButton = total > pageSize
    ? {
        text: page === 0
          ? `换一批（6-${Math.min(10, total)}）`
          : "上一批（1-5）",
        style: 3,
        key: `page:${reply.sessionId}:${page === 0 ? 1 : 0}`,
      }
    : {
        text: "取消",
        style: 3,
        key: `cancel:${reply.sessionId}`,
      };

  return {
    card_type: "button_interaction",
    task_id: taskId,
    source: { desc: "办公唱机 · OfficeSpin" },
    main_title: {
      title: truncate(`🔎 搜索结果：${reply.query}`, 32),
      desc,
    },
    horizontal_content_list: visible.map((track, offset) => {
      const displayIndex = startIndex + offset + 1;
      const artists = formatChineseArtistsList(track.artists);
      const source = track.catalog_source ? ` · ${providerLabel(track.catalog_source.provider)}` : "";
      return {
        keyname: `${displayIndex}. ${truncate(track.name, 14)}`,
        value: truncate(`${artists} · ${formatDuration(track.duration_ms)}${source}`, 28),
      };
    }),
    button_list: [
      ...visible.map((_, offset) => {
        const displayIndex = startIndex + offset + 1;
        return {
          text: `选第 ${displayIndex} 首`,
          style: offset === 0 ? 1 : 2,
          key: `select:${reply.sessionId}:${displayIndex}`,
        };
      }),
      footerButton,
    ],
  };
}

export function buildWeComSkipConfirmCard(taskId = makeTaskId("skip")): TemplateCard {
  return {
    card_type: "button_interaction",
    task_id: taskId,
    source: { desc: "办公唱机 · OfficeSpin" },
    main_title: {
      title: "⏭️ 确认切到下一首？",
      desc: "将立即切歌，办公室公放设备会同步切换。",
    },
    button_list: [
      { text: "确认切歌", style: 1, key: "confirm_skip" },
      { text: "先不切了", style: 3, key: "show_queue" },
    ],
  };
}

export function buildWeComQueuedCard(
  reply: Extract<JukeboxReply, { kind: "queued" }>,
  taskId = makeTaskId("queued"),
): TemplateCard {
  const artists = formatChineseArtistsList(reply.track.artists);
  const rows: Array<{ keyname: string; value: string }> = [
    { keyname: "歌手", value: truncate(artists, 28) },
    { keyname: "时长", value: formatDuration(reply.track.duration_ms) },
  ];
  if (reply.deviceName) rows.push({ keyname: "设备", value: truncate(reply.deviceName, 24) });
  if (reply.requestedByName) rows.push({ keyname: "点歌人", value: truncate(reply.requestedByName, 20) });
  rows.push({ keyname: "排位", value: truncate(reply.queueEstimate, 30) });

  return {
    card_type: "button_interaction",
    task_id: taskId,
    source: { desc: "办公唱机 · OfficeSpin" },
    main_title: {
      title: reply.alreadyQueued ? "ℹ️ 歌曲已在队列中" : "✅ 已加入播放队列",
      desc: truncate(reply.track.name, 38),
    },
    horizontal_content_list: rows.slice(0, 6),
    button_list: [
      { text: "查看队列", style: 1, key: "show_queue" },
      { text: "当前播放", style: 2, key: "show_current" },
      { text: "点歌榜", style: 2, key: "show_leaderboard" },
    ],
  };
}

export function buildWeComBatchQueuedCard(
  reply: Extract<JukeboxReply, { kind: "batch_queued" }>,
  taskId = makeTaskId("batch"),
): TemplateCard {
  return {
    card_type: "button_interaction",
    task_id: taskId,
    source: { desc: "办公唱机 · OfficeSpin" },
    main_title: {
      title: `✅ 批量入队 ${reply.tracks.length} 首`,
      desc: truncate(`来源：${reply.sourceTitle}`, 36),
    },
    horizontal_content_list: reply.tracks.slice(0, 5).map((track, idx) => ({
      keyname: `${idx + 1}. ${truncate(track.name, 14)}`,
      value: truncate(`${formatChineseArtistsList(track.artists)} · ${formatDuration(track.duration_ms)}`, 26),
    })),
    button_list: [
      { text: "查看队列", style: 1, key: "show_queue" },
      { text: "当前播放", style: 2, key: "show_current" },
      { text: "点歌榜", style: 2, key: "show_leaderboard" },
    ],
  };
}

export function buildWeComQueueCard(
  reply: Extract<JukeboxReply, { kind: "queue" }>,
  taskId = makeTaskId("queue"),
  notice?: string,
): TemplateCard {
  const rows: Array<{ keyname: string; value: string }> = [
    {
      keyname: "正在播放",
      value: reply.currentlyPlaying ? truncate(trackLabel(reply.currentlyPlaying), 28) : "暂无播放",
    },
  ];
  if (reply.upcoming.length === 0) {
    rows.push({ keyname: "接下来", value: "队列为空，可点下方氛围歌单" });
  } else {
    for (const entry of reply.upcoming.slice(0, 5)) {
      rows.push({
        keyname: `第 ${entry.position} 首`,
        value: truncate(trackLabel(entry.item), 28),
      });
    }
  }

  return {
    card_type: "button_interaction",
    task_id: taskId,
    source: { desc: "办公唱机 · OfficeSpin" },
    main_title: {
      title: "🎶 当前播放队列",
      desc: notice ? truncate(notice, 40) : `待播共 ${reply.totalUpcoming} 首`,
    },
    horizontal_content_list: rows.slice(0, 6),
    button_list: [
      { text: "刷新队列", style: 2, key: "show_queue" },
      { text: "切歌", style: 1, key: "skip_track" },
      { text: "随机一首", style: 2, key: "random_pick" },
      { text: "🎧 轻音乐", style: 2, key: "mood:轻音乐" },
    ],
  };
}

export function buildWeComCurrentCard(
  reply: Extract<JukeboxReply, { kind: "current" }>,
  taskId = makeTaskId("current"),
): TemplateCard {
  const playback = reply.playback;
  if (!playback?.item) {
    return buildWeComNoticeCard("🎵 当前播放", "当前没有检测到正在播放的曲目。", taskId);
  }
  const progressMs = playback.progress_ms ?? 0;
  const durationMs = playback.item.duration_ms;
  const rows: Array<{ keyname: string; value: string }> = [
    {
      keyname: "歌手",
      value: truncate(
        "artists" in playback.item
          ? formatChineseArtistsList(playback.item.artists)
          : playback.item.show?.name ?? "播客",
        28,
      ),
    },
    { keyname: "进度", value: `${formatDuration(progressMs)} / ${formatDuration(durationMs)}` },
    { keyname: "设备", value: truncate(playback.device?.name ?? "未知设备", 26) },
  ];
  if (reply.requestedByName) {
    rows.push({ keyname: "点歌人", value: truncate(reply.requestedByName, 20) });
  }

  return {
    card_type: "button_interaction",
    task_id: taskId,
    source: { desc: "办公唱机 · OfficeSpin" },
    main_title: {
      title: playback.is_playing ? "▶️ 正在播放" : "⏸️ 已暂停",
      desc: truncate(playback.item.name, 38),
    },
    horizontal_content_list: rows.slice(0, 6),
    button_list: [
      { text: "刷新", style: 2, key: "show_current" },
      { text: "切歌", style: 1, key: "skip_track" },
      { text: "查看队列", style: 2, key: "show_queue" },
      { text: "点歌榜", style: 2, key: "show_leaderboard" },
    ],
  };
}

export function buildWeComHelpCard(
  reply: Extract<JukeboxReply, { kind: "help" }>,
  taskId = makeTaskId("help"),
): TemplateCard {
  const rows: Array<{ keyname: string; value: string }> = [
    { keyname: "直接搜歌", value: "@机器人 晴天 周杰伦" },
    { keyname: "多源/短链", value: "支持 8 大平台搜歌与手机分享短链" },
    { keyname: "场景歌单", value: "来点轻音乐 / 午休歌单 / 提神歌单" },
  ];
  if (reply.isAdmin) {
    rows.push({ keyname: "管理员", value: "暂停 / 继续 / 音量 35" });
  }

  return {
    card_type: "button_interaction",
    task_id: taskId,
    source: { desc: "办公唱机 · OfficeSpin" },
    main_title: {
      title: "🎧 办公唱机点歌助手",
      desc: "直接发歌名、单曲链接，或点击下方快捷按钮",
    },
    horizontal_content_list: rows,
    button_list: [
      { text: "当前播放", style: 1, key: "show_current" },
      { text: "查看队列", style: 2, key: "show_queue" },
      { text: "点歌榜", style: 2, key: "show_leaderboard" },
      { text: "随机一首", style: 2, key: "random_pick" },
      { text: "🎧 轻音乐", style: 2, key: "mood:轻音乐" },
    ],
  };
}

export function buildWeComNoticeCard(
  title: string,
  desc: string,
  taskId = makeTaskId("notice"),
): TemplateCard {
  return {
    card_type: "button_interaction",
    task_id: taskId,
    source: { desc: "办公唱机 · OfficeSpin" },
    main_title: {
      title: truncate(title, 32),
      desc: truncate(desc, 64),
    },
    button_list: [
      { text: "查看队列", style: 2, key: "show_queue" },
      { text: "当前播放", style: 2, key: "show_current" },
    ],
  };
}

export function toWeComCardOutboundReply(
  reply: JukeboxReply,
  taskId?: string,
): WeComOutboundReply {
  const fallbackText = toWeComOutboundReply(reply);
  switch (reply.kind) {
    case "search_results":
      return { kind: "card", card: buildWeComSearchCard(reply, taskId), fallbackText };
    case "queued":
      return { kind: "card", card: buildWeComQueuedCard(reply, taskId), fallbackText };
    case "batch_queued":
      return { kind: "card", card: buildWeComBatchQueuedCard(reply, taskId), fallbackText };
    case "queue":
      return { kind: "card", card: buildWeComQueueCard(reply, taskId), fallbackText };
    case "current":
      return { kind: "card", card: buildWeComCurrentCard(reply, taskId), fallbackText };
    case "help":
      return { kind: "card", card: buildWeComHelpCard(reply, taskId), fallbackText };
    default:
      return fallbackText;
  }
}

function makeTaskId(prefix: string): string {
  return `os_${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}
