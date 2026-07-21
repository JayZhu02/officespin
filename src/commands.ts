export type BotCommand =
  | { kind: "request"; query: string }
  | { kind: "search"; query: string }
  | { kind: "select"; index: number }
  | { kind: "current" }
  | { kind: "queue" }
  | { kind: "mine" }
  | { kind: "devices" }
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
  if (isSpotifyTrackReference(text)) return { kind: "request", query: text };

  const searchMatch = text.match(/^搜索\s*[+＋:：]?\s*(.+)$/i);
  if (searchMatch?.[1]?.trim()) {
    const query = searchMatch[1].replace(/[+＋]+/g, " ").replace(/\s+/g, " ").trim();
    if (query) return { kind: "search", query };
  }

  const selectMatch = text.match(/^(?:(?:选择|选|第)\s*)?(\d{1,2})(?:\s*(?:首|号))?$/);
  if (selectMatch?.[1]) return { kind: "select", index: Number(selectMatch[1]) };

  const requestMatch = text.match(/^(?:点歌|来一首|来首|播放)\s*[:：]?\s*(.+)$/i);
  if (requestMatch?.[1]?.trim()) return { kind: "request", query: requestMatch[1].trim() };

  if (/^(?:当前|正在播放|现在放的|now)$/i.test(text)) return { kind: "current" };
  if (/^(?:队列|歌单|下一首是什么|queue)$/i.test(text)) return { kind: "queue" };
  if (/^(?:我的点歌|我的|额度)$/i.test(text)) return { kind: "mine" };
  if (/^(?:设备|播放器|devices?)$/i.test(text)) return { kind: "devices" };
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
    "• 搜索+歌名/歌手/专辑，然后回复序号",
    "• 点歌 歌名 歌手",
    "• 点歌 Spotify曲目链接",
    "• 当前 / 队列 / 我的点歌 / 设备 / 帮助",
  ];
  lines.push("• 切歌");
  if (isAdmin) lines.push("• 管理员：暂停 / 继续 / 音量 35");
  lines.push("提示：歌名容易重名时请补充歌手。群聊中记得先 @机器人。 ");
  return lines.join("\n").trimEnd();
}

function stripLeadingMention(value: string): string {
  // 某些钉钉客户端会把 “@机器人名” 留在 text.content 中。
  return value.replace(/^@[^\s]+\s*/, "");
}

function isSpotifyTrackReference(value: string): boolean {
  if (/^spotify:track:[A-Za-z0-9]{10,32}$/i.test(value)) return true;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "open.spotify.com") return false;
    const parts = url.pathname.split("/").filter(Boolean);
    const trackIndex = parts.findIndex((part) => part === "track");
    const id = trackIndex >= 0 ? parts[trackIndex + 1] : undefined;
    return Boolean(id && /^[A-Za-z0-9]{10,32}$/.test(id));
  } catch {
    return false;
  }
}
