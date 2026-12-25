import assert from "node:assert/strict";
import test from "node:test";

import { toDingTalkOutboundReply } from "../src/dingtalk-replies.js";
import type { JukeboxReply } from "../src/jukebox-reply.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

function sampleTrack(id: string, name: string, artist = "Jay Chou"): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: 230_000,
    explicit: false,
    artists: [{ id: `artist-${id}`, name: artist }],
    album: { name: "范特西" },
    external_urls: { spotify: `https://open.spotify.com/track/${id}` },
  };
}

test("formats search results, queued, current, queue, leaderboard, and help replies as DingTalk markdown", () => {
  const searchReply: Extract<JukeboxReply, { kind: "search_results" }> = {
    kind: "search_results",
    text: "plain",
    sessionId: "sess_1",
    query: "爱在西元前",
    tracks: [sampleTrack("t1", "愛在西元前", "Jay Chou")],
    expiresInMinutes: 10,
    needsChoice: true,
  };
  const searchOut = toDingTalkOutboundReply(searchReply);
  assert.equal(typeof searchOut, "object");
  if (typeof searchOut === "object") {
    assert.equal(searchOut.kind, "markdown");
    assert.ok(searchOut.text.includes("周杰伦"));
    assert.ok(!searchOut.text.includes("Jay Chou"));
    assert.ok(searchOut.text.includes("https://open.spotify.com/track/t1"));
  }

  const queuedOut = toDingTalkOutboundReply({
    kind: "queued",
    text: "plain",
    track: sampleTrack("t2", "大風吹", "No Party For Cao Dong"),
    deviceName: "办公室音箱",
    queueEstimate: "⏳ 预计第 1 首轮到",
    position: 1,
    estimatedWaitMs: 60_000,
    alreadyQueued: false,
    requestedByName: "小林",
    persisted: true,
  });
  assert.equal(typeof queuedOut, "object");
  if (typeof queuedOut === "object") {
    assert.ok(queuedOut.text.includes("草东没有派对"));
    assert.ok(queuedOut.text.includes("小林"));
  }

  const boardOut = toDingTalkOutboundReply({
    kind: "leaderboard",
    text: "plain",
    period: "all",
    sinceAt: Date.UTC(2026, 11, 20),
    totalRequests: 3,
    topTracks: [{ trackUri: "spotify:track:t1", trackName: "稻香", artists: "Jay Chou", count: 2 }],
    topRequesters: [{ requestedByName: "阿哲", count: 2 }],
  });
  assert.equal(typeof boardOut, "object");
  if (typeof boardOut === "object") {
    assert.ok(boardOut.text.includes("周杰伦"));
    assert.ok(boardOut.text.includes("阿哲"));
  }

  const helpOut = toDingTalkOutboundReply({ kind: "help", text: "plain", isAdmin: true });
  assert.equal(typeof helpOut, "object");
  if (typeof helpOut === "object") {
    assert.ok(helpOut.text.includes("管理员命令"));
  }

  // Plain utility replies stay plain text strings.
  assert.equal(toDingTalkOutboundReply({ kind: "text", text: "已暂停" }), "已暂停");
});
