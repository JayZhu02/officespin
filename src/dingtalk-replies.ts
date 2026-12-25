import { formatChineseArtistsList } from "./chinese-music-matching.js";
import type { DingTalkOutboundReply } from "./dingtalk-bot.js";
import type { JukeboxReply } from "./jukebox-reply.js";
import { formatDuration, trackLabel } from "./jukebox-service.js";
import { providerLabel } from "./music-catalog-router.js";

/**
 * Formats structured Jukebox replies as rich DingTalk Markdown cards over
 * `sessionWebhook`, while keeping short status/error responses as plain text.
 */
export function toDingTalkOutboundReply(reply: JukeboxReply): DingTalkOutboundReply {
  switch (reply.kind) {
    case "search_results": {
      const visible = reply.tracks.slice(0, 5);
      const heading = reply.needsChoice
        ? `#### 🔎 「${escapeDingTalkMd(reply.query)}」有多个结果，请回复序号`
        : `#### 🔎 「${escapeDingTalkMd(reply.query)}」搜索结果`;
      const lines = [heading, ""];
      visible.forEach((track, index) => {
        const artists = formatChineseArtistsList(track.artists);
        const album = track.album?.name ?? "未知专辑";
        const source = track.catalog_source
          ? ` · ${providerLabel(track.catalog_source.provider)}`
          : "";
        lines.push(
          `${index + 1}. **${mdTrackTitle(track.name, track.external_urls?.spotify)}** — ${escapeDingTalkMd(artists)}`,
          `> ${escapeDingTalkMd(album)} · ${formatDuration(track.duration_ms)}${escapeDingTalkMd(source)}`,
          "",
        );
      });
      lines.push(`请在 ${reply.expiresInMinutes} 分钟内回复序号（如 \`1\`）或 \`取消\`。`);
      return {
        kind: "markdown",
        title: `搜索结果：${reply.query}`,
        text: lines.join("\n"),
      };
    }
    case "queued": {
      const artists = formatChineseArtistsList(reply.track.artists);
      const album = reply.track.album?.name ?? "未知专辑";
      const lines = [
        reply.alreadyQueued ? "#### ℹ️ 歌曲已在队列中" : "#### ✅ 已加入播放队列",
        "",
        `**${mdTrackTitle(reply.track.name, reply.track.external_urls?.spotify)}** — ${escapeDingTalkMd(artists)}`,
        `> 💿 ${escapeDingTalkMd(album)} · ${formatDuration(reply.track.duration_ms)}`,
      ];
      if (reply.deviceName) lines.push(`- 🔈 播放设备：${escapeDingTalkMd(reply.deviceName)}`);
      if (reply.requestedByName) lines.push(`- 🙋 点歌人：${escapeDingTalkMd(reply.requestedByName)}`);
      lines.push(`- ${escapeDingTalkMd(reply.queueEstimate)}`);
      if (!reply.persisted) {
        lines.push("- ⚠️ 已入队，但本地点歌记录暂未保存，请勿重复提交。");
      }
      return {
        kind: "markdown",
        title: reply.alreadyQueued ? `已在队列：${reply.track.name}` : `已加入队列：${reply.track.name}`,
        text: lines.join("\n"),
      };
    }
    case "batch_queued": {
      const lines = [
        `#### ✅ 批量入队 ${reply.tracks.length} 首（${escapeDingTalkMd(reply.sourceTitle)}）`,
        "",
      ];
      reply.tracks.forEach((track, index) => {
        const artists = formatChineseArtistsList(track.artists);
        lines.push(
          `${index + 1}. **${mdTrackTitle(track.name, track.external_urls?.spotify)}** — ${escapeDingTalkMd(artists)} · ${formatDuration(track.duration_ms)}`,
        );
      });
      if (reply.deviceName) lines.push("", `- 🔈 设备：${escapeDingTalkMd(reply.deviceName)}`);
      if (reply.requestedByName) lines.push(`- 🙋 点歌人：${escapeDingTalkMd(reply.requestedByName)}`);
      if (reply.skippedCount > 0) lines.push(`- ℹ️ 已跳过 ${reply.skippedCount} 首近期点过的曲目`);
      return {
        kind: "markdown",
        title: `批量入队 ${reply.tracks.length} 首`,
        text: lines.join("\n"),
      };
    }
    case "queue": {
      const lines = ["#### 🎶 当前播放队列", ""];
      if (reply.currentlyPlaying) {
        const requester = reply.currentlyPlayingRequestedByName
          ? ` · 由 ${reply.currentlyPlayingRequestedByName} 点`
          : "";
        lines.push(
          `**正在播放**：${escapeDingTalkMd(trackLabel(reply.currentlyPlaying))}${escapeDingTalkMd(requester)}`,
        );
      } else {
        lines.push("**正在播放**：当前没有播放曲目");
      }
      lines.push("", "**接下来排队：**");
      if (reply.upcoming.length === 0) {
        lines.push("> （队列为空，直接 @机器人 发歌名或 `来点轻音乐` 点播）");
      } else {
        for (const entry of reply.upcoming) {
          const details = [
            entry.requestedByName ? `由 ${entry.requestedByName} 点` : null,
            entry.estimatedWaitMs === null
              ? null
              : entry.estimatedWaitMs < 60_000
                ? "不到 1 分钟后"
                : `约 ${Math.ceil(entry.estimatedWaitMs / 60_000)} 分钟后`,
          ].filter((value): value is string => Boolean(value));
          const suffix = details.length > 0 ? ` · ${details.join(" · ")}` : "";
          lines.push(
            `${entry.position}. ${escapeDingTalkMd(trackLabel(entry.item))}${escapeDingTalkMd(suffix)}`,
          );
        }
        if (reply.totalUpcoming > reply.upcoming.length) {
          lines.push(`- …另有 ${reply.totalUpcoming - reply.upcoming.length} 首`);
        }
      }
      return {
        kind: "markdown",
        title: "当前播放队列",
        text: lines.join("\n"),
      };
    }
    case "current": {
      const playback = reply.playback;
      if (!playback?.item) {
        return {
          kind: "markdown",
          title: "当前播放",
          text: "#### 🎵 当前播放\n\n当前没有检测到正在播放的曲目。",
        };
      }
      const progressMs = playback.progress_ms ?? 0;
      const durationMs = playback.item.duration_ms;
      const heading = playback.is_playing ? "#### ▶️ 正在播放" : "#### ⏸️ 已暂停";
      const volumeSuffix = typeof playback.device?.volume_percent === "number"
        ? ` · 音量 ${playback.device.volume_percent}%`
        : "";
      const lines = [
        heading,
        "",
        `**${mdTrackTitle(playback.item.name, playback.item.external_urls?.spotify)}** — ${escapeDingTalkMd("artists" in playback.item ? formatChineseArtistsList(playback.item.artists) : playback.item.show?.name ?? "播客")}`,
        `> ⏱️ ${renderProgressBar(progressMs, durationMs)} ${formatDuration(progressMs)} / ${formatDuration(durationMs)}`,
        `- 🔈 设备：${escapeDingTalkMd(playback.device?.name ?? "未知设备")}${volumeSuffix}`,
      ];
      if (reply.requestedByName) {
        lines.push(`- 🙋 点歌人：${escapeDingTalkMd(reply.requestedByName)}`);
      }
      return {
        kind: "markdown",
        title: `正在播放：${playback.item.name}`,
        text: lines.join("\n"),
      };
    }
    case "leaderboard": {
      const periodLabel = reply.period === "today"
        ? "今日"
        : reply.period === "7d"
          ? "近 7 天"
          : reply.period === "30d"
            ? "近 30 天"
            : "持续累计总榜";
      const lines = [
        `#### 🏆 办公室点歌榜（${periodLabel} · 共 ${reply.totalRequests} 次）`,
        "",
      ];
      if (reply.totalRequests === 0) {
        lines.push("暂无点歌记录，直接 `@机器人 歌名` 点第一首歌吧！");
      } else {
        lines.push("**🔥 热门曲目**");
        reply.topTracks.forEach((entry, index) => {
          lines.push(
            `${index + 1}. **${escapeDingTalkMd(entry.trackName)}** — ${escapeDingTalkMd(formatChineseArtistsList(entry.artists))}（${entry.count} 次）`,
          );
        });
        if (reply.topRequesters.length > 0) {
          lines.push("", "**🌟 点歌达人**");
          reply.topRequesters.forEach((entry, index) => {
            lines.push(`${index + 1}. ${escapeDingTalkMd(entry.requestedByName)}（${entry.count} 首）`);
          });
        }
      }
      return {
        kind: "markdown",
        title: "办公室点歌榜",
        text: lines.join("\n"),
      };
    }
    case "help": {
      const lines = [
        "#### 🎧 办公室点歌助手",
        "",
        "- **直接搜歌**：`@机器人 晴天 周杰伦`（无需写「点歌」前缀）",
        "- **多源搜歌**：`点歌 网易云/QQ音乐/Apple Music/酷狗/酷我/B站 歌名`",
        "- **单曲链接**：支持 Spotify / 网易云 / QQ / Apple Music / 酷狗 / 酷我 / B站 / YouTube 链接",
        "- **氛围歌单**：`来点轻音乐` / `午休歌单` / `提神歌单` / `华语经典` / `歌单 <Spotify链接>`",
        "- **常用命令**：`当前` / `队列` / `切歌` / `我的点歌` / `点歌榜` / `随机` / `状态`",
      ];
      if (reply.isAdmin) {
        lines.push("- **管理员命令**：`暂停` / `继续` / `音量 35`");
      }
      return {
        kind: "markdown",
        title: "办公室点歌助手",
        text: lines.join("\n"),
      };
    }
    default:
      return reply.text;
  }
}

function escapeDingTalkMd(value: string): string {
  return value.replace(/([\\`*_~[\]<>])/g, "\\$1");
}

function safeSpotifyUrl(url: string | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed.startsWith("https://open.spotify.com/")) return null;
  if (/[\s()[\]<>]/.test(trimmed)) return null;
  return trimmed;
}

function mdTrackTitle(name: string, externalUrl?: string): string {
  const safeName = escapeDingTalkMd(name);
  const url = safeSpotifyUrl(externalUrl);
  return url ? `[${safeName}](${url})` : safeName;
}

function renderProgressBar(progressMs: number, durationMs: number, width = 12): string {
  const safeDuration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1;
  const safeProgress = Math.min(safeDuration, Math.max(0, Number.isFinite(progressMs) ? progressMs : 0));
  const position = Math.min(width - 1, Math.max(0, Math.round((safeProgress / safeDuration) * (width - 1))));
  return `${"━".repeat(position)}●${"─".repeat(width - 1 - position)}`;
}
