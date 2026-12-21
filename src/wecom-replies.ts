import { toDingTalkOutboundReply } from "./dingtalk-replies.js";
import type { JukeboxReply } from "./jukebox-reply.js";

/**
 * Formats structured Jukebox replies as crisp WeCom AI Bot Markdown for
 * `replyStream(..., finish: true)`.
 */
export function toWeComOutboundReply(reply: JukeboxReply): string {
  const formatted = toDingTalkOutboundReply(reply);
  return typeof formatted === "string" ? formatted : formatted.text;
}
