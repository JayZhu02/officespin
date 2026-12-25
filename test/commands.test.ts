import assert from "node:assert/strict";
import test from "node:test";

import { helpText, parseCommand } from "../src/commands.js";

test("parses Chinese song requests and playback commands", () => {
  assert.deepEqual(parseCommand("点歌 晴天 周杰伦"), {
    kind: "request",
    query: "晴天 周杰伦",
  });
  assert.deepEqual(parseCommand("来一首：夜曲 周杰伦"), {
    kind: "request",
    query: "夜曲 周杰伦",
  });
  assert.deepEqual(parseCommand("当前"), { kind: "current" });
  assert.deepEqual(parseCommand("队列"), { kind: "queue" });
  assert.deepEqual(parseCommand("切歌"), { kind: "skip" });
  assert.deepEqual(parseCommand("暂停"), { kind: "pause" });
  assert.deepEqual(parseCommand("继续"), { kind: "resume" });
  assert.deepEqual(parseCommand("我的点歌"), { kind: "mine" });
  assert.deepEqual(parseCommand("我的"), { kind: "mine" });
  assert.deepEqual(parseCommand("额度"), { kind: "mine" });
  assert.deepEqual(parseCommand("点歌榜"), { kind: "leaderboard", period: "all" });
  assert.deepEqual(parseCommand("总榜"), { kind: "leaderboard", period: "all" });
  assert.deepEqual(parseCommand("热歌"), { kind: "leaderboard", period: "all" });
  assert.deepEqual(parseCommand("top"), { kind: "leaderboard", period: "all" });
  assert.deepEqual(parseCommand("今日点歌榜"), { kind: "leaderboard", period: "today" });
  assert.deepEqual(parseCommand("周榜"), { kind: "leaderboard", period: "7d" });
  assert.deepEqual(parseCommand("月榜"), { kind: "leaderboard", period: "30d" });
  assert.deepEqual(parseCommand("随便放"), { kind: "random" });
  assert.deepEqual(parseCommand("来首随机"), { kind: "random" });
  assert.deepEqual(parseCommand("来点轻音乐"), { kind: "playlist", query: "轻音乐" });
  assert.deepEqual(parseCommand("午休歌单"), { kind: "playlist", query: "午休歌单" });
  assert.deepEqual(
    parseCommand("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc"),
    {
      kind: "playlist",
      query: "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc",
    },
  );
  assert.deepEqual(parseCommand("我的ID"), { kind: "identity" });
  assert.deepEqual(parseCommand("用户 id"), { kind: "identity" });
});

test("strips a leading @ mention, slash, whitespace, and zero-width characters", () => {
  assert.deepEqual(parseCommand("  @点歌机器人   /点歌\u200B 稻香 周杰伦  "), {
    kind: "request",
    query: "稻香 周杰伦",
  });
});

test("treats Spotify track URLs as song requests", () => {
  const url = "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=test";
  assert.deepEqual(parseCommand(url), { kind: "request", query: url });

  const localizedUrl = "https://open.spotify.com/intl-zh/track/4uLU6hMCjMI75M1A2tKUQC";
  assert.deepEqual(parseCommand(localizedUrl), {
    kind: "request",
    query: localizedUrl,
  });
});

test("treats 网易云 and QQ music track URLs as song requests", () => {
  const netease = "https://music.163.com/song?id=185709";
  const qq = "https://y.qq.com/n/ryqq/songDetail/003aAYrm3GE0Ac";
  assert.deepEqual(parseCommand(netease), { kind: "request", query: netease });
  assert.deepEqual(parseCommand(qq), { kind: "request", query: qq });
});

test("parses search commands with song, artist, and album terms", () => {
  assert.deepEqual(parseCommand("搜索+晴天"), { kind: "search", query: "晴天" });
  assert.deepEqual(parseCommand("搜索 歌名 歌手"), {
    kind: "search",
    query: "歌名 歌手",
  });
  assert.deepEqual(parseCommand("搜索 歌名 专辑"), {
    kind: "search",
    query: "歌名 专辑",
  });
  assert.deepEqual(parseCommand("搜索+晴天+周杰伦"), {
    kind: "search",
    query: "晴天 周杰伦",
  });
  assert.deepEqual(parseCommand("搜歌 稻香 周杰伦"), {
    kind: "search",
    query: "稻香 周杰伦",
  });
  assert.deepEqual(parseCommand("搜歌+晴天"), {
    kind: "search",
    query: "晴天",
  });
});

test("parses bare and labelled search-result selections", () => {
  assert.deepEqual(parseCommand("1"), { kind: "select", index: 1 });
  assert.deepEqual(parseCommand("选择 2"), { kind: "select", index: 2 });
  assert.deepEqual(parseCommand("第3首"), { kind: "select", index: 3 });
});

test("parses status and search-selection cancellation without swallowing song titles", () => {
  assert.deepEqual(parseCommand("状态"), { kind: "status" });
  assert.deepEqual(parseCommand("status"), { kind: "status" });
  assert.deepEqual(parseCommand("取消选择"), { kind: "cancelSelection" });
  assert.deepEqual(parseCommand("取消"), { kind: "cancelSelection" });
  assert.deepEqual(parseCommand("点歌 取消"), { kind: "request", query: "取消" });
  assert.deepEqual(parseCommand("搜索 取消"), { kind: "search", query: "取消" });
});

test("lists status and cancellation in help", () => {
  const help = helpText(false);
  assert.match(help, /状态/);
  assert.match(help, /取消选择/);
  assert.match(help, /网易云/);
  assert.match(help, /QQ 音乐/);
  assert.match(help, /我的ID/);
});

test("parses volume limits and rejects malformed or out-of-range volume", () => {
  assert.deepEqual(parseCommand("音量 0"), { kind: "volume", percent: 0 });
  assert.deepEqual(parseCommand("volume: 100%"), { kind: "volume", percent: 100 });

  for (const input of ["音量 -1", "音量 101", "音量 50.5", "音量 大点", "volume 1000"]) {
    assert.deepEqual(parseCommand(input), { kind: "unknown", original: input });
  }
});
