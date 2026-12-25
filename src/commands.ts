import type { LeaderboardPeriod } from "./control-api.js";
import { containsMusicShareUrl } from "./music-share-resolver.js";
import { isMusicTrackReference } from "./music-track-reference.js";
import { isSpotifyPlaylistReference } from "./spotify-track-reference.js";

export type BotCommand =
  | { kind: "request"; query: string }
  | { kind: "playlist"; query: string }
  | { kind: "search"; query: string }
  | { kind: "select"; index: number }
  | { kind: "current" }
  | { kind: "queue" }
  | { kind: "mine" }
  | { kind: "leaderboard"; period?: LeaderboardPeriod }
  | { kind: "random" }
  | { kind: "identity" }
  | { kind: "status" }
  | { kind: "cancelSelection" }
  | { kind: "devices" }
  | { kind: "switchDevice"; query: string }
  | { kind: "lyrics" }
  | { kind: "radio" }
  | { kind: "automation" }
  | { kind: "skip" }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "volume"; percent: number }
  | { kind: "help" }
  | { kind: "unknown"; original: string };

export function parseCommand(raw: string): BotCommand {
  const original = raw.replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
  const text = stripLeadingMention(original).replace(/^\//, "").trim();

  if (!text) return { kind: "help" };
  if (isSpotifyPlaylistReference(text)) return { kind: "playlist", query: text };
  if (isMusicTrackReference(text) || containsMusicShareUrl(text)) {
    return { kind: "request", query: text };
  }

  const searchMatch = text.match(/^(?:搜索|搜歌)\s*[+＋:：]?\s*(.+)$/i);
  if (searchMatch?.[1]?.trim()) {
    const query = searchMatch[1].replace(/[+＋]+/g, " ").replace(/\s+/g, " ").trim();
    if (query) return { kind: "search", query };
  }

  const selectMatch = text.match(/^(?:(?:选择|选|第)\s*)?(\d{1,2})(?:\s*(?:首|号))?$/);
  if (selectMatch?.[1]) return { kind: "select", index: Number(selectMatch[1]) };

  if (/^(?:今日点歌榜|今日热歌|今日榜单|今天点歌榜|今天热歌|日榜)$/i.test(text)) {
    return { kind: "leaderboard", period: "today" };
  }
  if (/^(?:本周点歌榜|本周热歌|本周榜单|周榜|近\s*7\s*天点歌榜|7\s*天榜)$/i.test(text)) {
    return { kind: "leaderboard", period: "7d" };
  }
  if (/^(?:本月点歌榜|本月热歌|本月榜单|月榜|近\s*30\s*天点歌榜|30\s*天榜)$/i.test(text)) {
    return { kind: "leaderboard", period: "30d" };
  }
  if (/^(?:点歌榜|历史点歌榜|累计点歌榜|总榜|热歌榜|热歌|排行榜|榜单|top|charts?)$/i.test(text)) {
    return { kind: "leaderboard", period: "all" };
  }
  if (/^(?:随便放|随便来一首|来首随机|随机点歌|随机|猜你喜欢|shuffle|random)$/i.test(text)) {
    return { kind: "random" };
  }

  const playlistMatch = text.match(/^(?:歌单|播放歌单|批量点歌|playlist)\s*[:：]?\s*(.+)$/i);
  if (playlistMatch?.[1]?.trim()) {
    return { kind: "playlist", query: playlistMatch[1].trim() };
  }
  const moodMatch = text.match(
    /^(?:来点|放点|来些|播放)?\s*(轻音乐|午休歌单|专注歌单|工作歌单|提神歌单|下班歌单|华语经典|爵士歌单|咖啡馆|纯音乐|lofi)$/i,
  );
  if (moodMatch?.[1]) {
    return { kind: "playlist", query: moodMatch[1].trim() };
  }

  const requestMatch = text.match(/^(?:点歌|来一首|来首|播放)\s*[:：]?\s*(.+)$/i);
  if (requestMatch?.[1]?.trim()) return { kind: "request", query: requestMatch[1].trim() };

  if (/^(?:当前|正在播放|现在放的|now)$/i.test(text)) return { kind: "current" };
  if (/^(?:队列|歌单|下一首是什么|queue)$/i.test(text)) return { kind: "queue" };
  if (/^(?:我的点歌|我的|额度)$/i.test(text)) return { kind: "mine" };
  if (/^(?:我的\s*(?:id|ID)|用户\s*(?:id|ID)|whoami)$/i.test(text)) {
    return { kind: "identity" };
  }
  if (/^(?:状态|status)$/i.test(text)) return { kind: "status" };
  if (/^(?:取消选择|取消)$/i.test(text)) return { kind: "cancelSelection" };
  if (/^(?:设备|播放器|devices?)$/i.test(text)) return { kind: "devices" };
  const switchDeviceMatch = text.match(/^(?:切换设备|切设备|选择设备|设备切换|switch\s*device)\s*[:：]?\s*(.+)$/i);
  if (switchDeviceMatch?.[1]?.trim()) {
    return { kind: "switchDevice", query: switchDeviceMatch[1].trim() };
  }
  if (/^(?:歌词|当前歌词|看歌词|lyrics?)$/i.test(text)) return { kind: "lyrics" };
  if (/^(?:实时面板|电台面板|电台大屏|置顶电台|实时电台|点歌台|控制台|radio|console)$/i.test(text)) {
    return { kind: "radio" };
  }
  if (/^(?:自动化|定时设置|办公自动化|加班模式|automation)$/i.test(text)) {
    return { kind: "automation" };
  }
  if (/^(?:切歌|下一首|跳过|skip)$/i.test(text)) return { kind: "skip" };
  if (/^(?:暂停|pause)$/i.test(text)) return { kind: "pause" };
  if (/^(?:继续|恢复播放|resume)$/i.test(text)) return { kind: "resume" };
  if (/^(?:帮助|菜单|命令|help|\?)$/i.test(text)) return { kind: "help" };

  const volumeMatch = text.match(/^(?:音量|volume)\s*[:：]?\s*(\d{1,3})\s*%?$/i);
  if (volumeMatch?.[1]) {
    const percent = Number(volumeMatch[1]);
    if (percent >= 0 && percent <= 100) return { kind: "volume", percent };
  }

  return { kind: "unknown", original: text };
}

export function helpText(isAdmin: boolean): string {
  const lines = [
    "🎧 群点歌命令",
    "• 搜索/搜歌+歌名/歌手/专辑（可点击卡片按钮或回复序号入队）",
    "• 点歌 歌名 歌手",
    "• 点歌 网易云 / QQ 音乐 / Apple Music / 酷狗 / 酷我 / B站 歌名",
    "• 直接发送单曲链接或手机 App 分享文案（支持 8 大音乐平台与短链）",
    "• 歌单 <Spotify 歌单链接> / 来点轻音乐 / 午休歌单 / 提神歌单（一次随机入队 3 首）",
    "• 当前 / 队列 / 歌词 / 实时面板 / 我的点歌 / 点歌榜 / 随机 / 我的ID / 状态 / 设备 / 帮助",
    "• 取消选择",
  ];
  lines.push("• 切歌");
  if (isAdmin) lines.push("• 管理员：暂停 / 继续 / 音量 35 / 切换设备 <设备名> / 自动化");
  lines.push("提示：歌名容易重名时请补充歌手。群聊中记得先 @机器人。 ");
  return lines.join("\n").trimEnd();
}

function stripLeadingMention(value: string): string {
  // 某些钉钉客户端会把 “@机器人名” 留在 text.content 中。
  return value.replace(/^@[^\s]+\s*/, "");
}
