import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAutomationCard,
  buildCancelledCard,
  buildCurrentCard,
  buildDailySummaryCard,
  buildDevicesCard,
  buildHelpCard,
  buildLeaderboardCard,
  buildLiveRadioCard,
  buildLyricsCard,
  buildMineCard,
  buildNoticeCard,
  buildNowPlayingAnnouncementCard,
  buildProcessingCard,
  buildQueueCard,
  buildQueuedCard,
  buildSearchResultsCard,
  buildSkipVoteCard,
  buildStatusCard,
  buildWelcomeCard,
  coverImageUrlForItem,
  parseFeishuCardAction,
  toFeishuOutboundReply,
  type FeishuCard2,
} from "../src/feishu-cards.js";
import type { JukeboxReply } from "../src/jukebox-reply.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

function sampleTrack(id: string, name: string, artist = "周杰伦"): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: 225_000,
    explicit: false,
    artists: [{ id: `artist-${id}`, name: artist }],
    album: { name: "叶惠美" },
  };
}

function collectButtons(card: FeishuCard2): Array<Record<string, unknown>> {
  const buttons: Array<Record<string, unknown>> = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.tag === "button") buttons.push(obj);
    for (const value of Object.values(obj)) {
      visit(value);
    }
  };
  visit(card.body);
  return buttons;
}

function assertValidCardButtons(card: FeishuCard2): void {
  assert.equal(card.schema, "2.0");
  assert.equal(card.config.update_multi, true);
  const buttons = collectButtons(card);
  const seenIds = new Set<string>();
  for (const button of buttons) {
    assert.equal(typeof button.element_id, "string");
    const elementId = button.element_id as string;
    assert.match(elementId, /^[A-Za-z0-9_]{1,20}$/);
    assert.equal(seenIds.has(elementId), false, `duplicate element_id: ${elementId}`);
    seenIds.add(elementId);

    assert.ok(Array.isArray(button.behaviors));
    const behavior = (button.behaviors as Array<Record<string, unknown>>)[0]!;
    assert.equal(behavior.type, "callback");
    assert.ok(behavior.value && typeof behavior.value === "object");
    for (const fieldValue of Object.values(behavior.value as Record<string, unknown>)) {
      assert.equal(typeof fieldValue, "string");
    }
  }
}

test("builds valid Card JSON 2.0 search cards with unique element_ids and string callback payloads", () => {
  const reply: Extract<JukeboxReply, { kind: "search_results" }> = {
    kind: "search_results",
    text: "fallback",
    sessionId: "sess_abc123",
    query: "晴天",
    tracks: [
      sampleTrack("t1", "晴天"),
      {
        ...sampleTrack("t2", "晴天 (Live)"),
        catalog_source: {
          provider: "netease",
          id: "123",
          name: "晴天",
          artists: ["周杰伦"],
          externalUrl: "https://music.163.com/song?id=123",
        },
      },
    ],
    expiresInMinutes: 10,
    needsChoice: true,
  };

  const card = buildSearchResultsCard(reply);
  assertValidCardButtons(card);

  const serialized = JSON.stringify(card);
  assert.ok(serialized.includes("晴天 (Live)"), "parentheses should not be backslash-escaped");

  const buttons = collectButtons(card);
  // 2 select buttons + 5 source-switch buttons (NetEase/QQ/Apple/KuGou/KuWo) + 1 cancel button
  assert.equal(buttons.length, 8);
  const firstAction = parseFeishuCardAction(
    ((buttons[0]!.behaviors as Array<Record<string, unknown>>)[0]!).value,
  );
  assert.deepEqual(firstAction, {
    action: "select_track",
    sessionId: "sess_abc123",
    index: 1,
  });

  const cancelBtn = buttons.find((button) => button.element_id === "btn_cancel_search");
  assert.ok(cancelBtn);
  const cancelAction = parseFeishuCardAction(
    ((cancelBtn.behaviors as Array<Record<string, unknown>>)[0]!).value,
  );
  assert.deepEqual(cancelAction, {
    action: "cancel_search",
    sessionId: "sess_abc123",
  });

  const neteaseSwitch = buttons.find((button) => button.element_id === "btn_src_netease");
  assert.ok(neteaseSwitch);
  assert.deepEqual(
    parseFeishuCardAction(((neteaseSwitch.behaviors as Array<Record<string, unknown>>)[0]!).value),
    { action: "switch_source", provider: "netease", query: "晴天" },
  );
});

test("builds valid queued, queue, current, and notice cards", () => {
  const queuedCard = buildQueuedCard({
    kind: "queued",
    text: "queued",
    track: sampleTrack("t1", "稻香"),
    deviceName: "办公室音箱",
    queueEstimate: "⏳ 预计第 2 首轮到，约 4 分钟后播放。",
    position: 2,
    estimatedWaitMs: 240_000,
    alreadyQueued: false,
    requestedByName: "Alice",
    persisted: true,
  });
  assertValidCardButtons(queuedCard);
  assert.equal(queuedCard.header.template, "green");

  const queueCard = buildQueueCard({
    kind: "queue",
    text: "queue",
    currentlyPlaying: sampleTrack("cur", "七里香"),
    upcoming: [
      {
        position: 1,
        item: sampleTrack("next", "稻香"),
        requestedByName: "Alice",
        estimatedWaitMs: 120_000,
      },
    ],
    totalUpcoming: 3,
  });
  assertValidCardButtons(queueCard);
  assert.equal(queueCard.header.template, "indigo");

  const currentCard = buildCurrentCard({
    kind: "current",
    text: "current",
    playback: {
      is_playing: true,
      progress_ms: 45_000,
      item: sampleTrack("cur", "七里香"),
      device: {
        id: "dev1",
        is_active: true,
        is_private_session: false,
        is_restricted: false,
        name: "办公室音箱",
        type: "Computer",
        volume_percent: 40,
      },
    },
  });
  assertValidCardButtons(currentCard);
  assert.equal(currentCard.header.template, "turquoise");

  assertValidCardButtons(buildCancelledCard("已取消"));
  assertValidCardButtons(buildProcessingCard());
  assertValidCardButtons(buildNoticeCard("提示", "内容", "orange"));
});

test("parseFeishuCardAction rejects malformed payloads and supports JSON strings", () => {
  assert.deepEqual(
    parseFeishuCardAction(JSON.stringify({ action: "select_track", sessionId: "s1", index: "2" })),
    { action: "select_track", sessionId: "s1", index: 2 },
  );
  assert.deepEqual(parseFeishuCardAction({ action: "skip_track" }), { action: "skip_track" });
  assert.equal(parseFeishuCardAction(null), null);
  assert.equal(parseFeishuCardAction({ action: "select_track", sessionId: "", index: "1" }), null);
  assert.equal(parseFeishuCardAction({ action: "select_track", sessionId: "s1", index: "0" }), null);
  assert.equal(parseFeishuCardAction({ action: "unknown_action" }), null);
});

test("toFeishuOutboundReply maps interactive replies to cards and utility replies to text", () => {
  const cardReply = toFeishuOutboundReply({
    kind: "search_results",
    text: "plain",
    sessionId: "s1",
    query: "稻香",
    tracks: [sampleTrack("t1", "稻香")],
    expiresInMinutes: 10,
    needsChoice: true,
  });
  assert.equal(cardReply.kind, "card");
  if (cardReply.kind === "card") {
    assert.equal(cardReply.fallbackText, "plain");
    assert.equal(cardReply.card.schema, "2.0");
  }

  const textReply = toFeishuOutboundReply({ kind: "text", text: "帮助文本" });
  assert.deepEqual(textReply, { kind: "text", text: "帮助文本" });

  const helpOutbound = toFeishuOutboundReply({ kind: "help", text: "帮助文本", isAdmin: false });
  assert.equal(helpOutbound.kind, "card");
});

test("paginates search cards beyond 5 tracks, adds skip confirmations, and builds help cards", () => {
  const tenTracks = Array.from({ length: 8 }, (_, idx) =>
    sampleTrack(`t${idx + 1}`, `晴天 ${idx + 1}`),
  );
  const pageZero = buildSearchResultsCard({
    kind: "search_results",
    text: "fallback",
    sessionId: "sess_page",
    query: "晴天",
    tracks: tenTracks,
    page: 0,
    expiresInMinutes: 10,
    needsChoice: true,
  });
  assertValidCardButtons(pageZero);
  const pageZeroButtons = collectButtons(pageZero);
  // 5 select buttons + 1 page button + 5 source-switch buttons + 1 cancel button
  assert.equal(pageZeroButtons.length, 12);
  const nextPageBtn = pageZeroButtons.find((btn) => btn.element_id === "btn_page_search");
  assert.ok(nextPageBtn);
  assert.deepEqual(
    parseFeishuCardAction(((nextPageBtn.behaviors as Array<Record<string, unknown>>)[0]!).value),
    { action: "page_search", sessionId: "sess_page", page: 1 },
  );

  const pageOne = buildSearchResultsCard({
    kind: "search_results",
    text: "fallback",
    sessionId: "sess_page",
    query: "晴天",
    tracks: tenTracks,
    page: 1,
    expiresInMinutes: 10,
    needsChoice: false,
  });
  assertValidCardButtons(pageOne);
  const pageOneButtons = collectButtons(pageOne);
  // 3 select buttons (6, 7, 8) + 1 prev-page button + 5 source-switch buttons + 1 cancel button
  assert.equal(pageOneButtons.length, 10);
  assert.equal(pageOneButtons[0]!.element_id, "btn_select_6");
  const prevPageBtn = pageOneButtons.find((btn) => btn.element_id === "btn_page_search");
  assert.ok(prevPageBtn);
  assert.deepEqual(
    parseFeishuCardAction(((prevPageBtn.behaviors as Array<Record<string, unknown>>)[0]!).value),
    { action: "page_search", sessionId: "sess_page", page: 0 },
  );
  assert.equal(parseFeishuCardAction({ action: "page_search", sessionId: "s1", page: "2" }), null);

  const helpCard = buildHelpCard({ kind: "help", text: "help", isAdmin: true });
  assertValidCardButtons(helpCard);
  const helpButtons = collectButtons(helpCard);
  const helpSkip = helpButtons.find((btn) => btn.element_id === "btn_skip_track");
  assert.ok(helpSkip?.confirm, "skip button on help card must include confirm dialog");

  const queueCard = buildQueueCard(
    {
      kind: "queue",
      text: "queue",
      currentlyPlaying: sampleTrack("cur", "七里香"),
      upcoming: [],
      totalUpcoming: 0,
    },
    "⏭️ 由 小林 切到下一首。",
  );
  assertValidCardButtons(queueCard);
  assert.ok(JSON.stringify(queueCard).includes("由 小林 切到下一首"));
  const queueSkip = collectButtons(queueCard).find((btn) => btn.element_id === "btn_skip_track");
  assert.ok(queueSkip?.confirm, "skip button on queue card must include confirm dialog");

  const mineCard = buildMineCard({
    kind: "mine",
    text: "mine",
    userName: "小林",
    recentRequests: [
      {
        trackUri: "spotify:track:t1",
        trackName: "晴天",
        artists: "周杰伦",
        requestedAt: Date.now(),
      },
    ],
    queuedMatches: [
      {
        position: 2,
        item: sampleTrack("t1", "晴天"),
        estimatedWaitMs: 120_000,
      },
    ],
    queueUnavailable: false,
  });
  assertValidCardButtons(mineCard);
  assert.equal(mineCard.header.template, "purple");

  const boardCard = buildLeaderboardCard({
    kind: "leaderboard",
    text: "board",
    period: "all",
    sinceAt: Date.UTC(2026, 11, 20),
    totalRequests: 4,
    topTracks: [
      { trackUri: "spotify:track:t1", trackName: "晴天", artists: "周杰伦", count: 2 },
    ],
    topRequesters: [{ requestedByName: "小林", count: 3 }],
  });
  assertValidCardButtons(boardCard);
  assert.equal(boardCard.header.template, "yellow");
  assert.match(boardCard.header.subtitle?.content ?? "", /累计总榜/);
  assert.deepEqual(
    parseFeishuCardAction({ action: "show_leaderboard" }),
    { action: "show_leaderboard" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "show_leaderboard", period: "7d" }),
    { action: "show_leaderboard", period: "7d" },
  );

  // Spotify external URL renders as a clickable markdown link in search/current cards.
  const linkedTrack: SpotifyTrack = {
    ...sampleTrack("t9", "晴天"),
    external_urls: { spotify: "https://open.spotify.com/track/t9" },
  };
  const linkedSearch = buildSearchResultsCard(
    {
      kind: "search_results",
      text: "fallback",
      sessionId: "sess_link",
      query: "晴天",
      tracks: [
        {
          ...linkedTrack,
          album: {
            name: "叶惠美",
            images: [{ url: "https://i.scdn.co/image/cover-1", width: 300, height: 300 }],
          },
        },
      ],
      initiatedByName: "小林",
      page: 0,
      expiresInMinutes: 10,
      needsChoice: true,
    },
    new Map([["https://i.scdn.co/image/cover-1", "img_v3_cover_1"]]),
  );
  assertValidCardButtons(linkedSearch);
  const linkedJson = JSON.stringify(linkedSearch);
  assert.ok(linkedJson.includes("[晴天](https://open.spotify.com/track/t9)"));
  assert.ok(linkedJson.includes("img_v3_cover_1"));
  assert.ok(linkedJson.includes("由 小林 发起"));

  // Form search, requeue URI, playback toggle, and volume adjustment actions parse cleanly.
  assert.deepEqual(
    parseFeishuCardAction({ action: "form_search" }, { formValue: { query: "  稻香 周杰伦 " } }),
    { action: "form_search", query: "稻香 周杰伦" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "queue_uri", uri: "spotify:track:abc" }),
    { action: "queue_uri", uri: "spotify:track:abc" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "toggle_playback", target: "pause" }),
    { action: "toggle_playback", target: "pause" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "adjust_volume", delta: "-10" }),
    { action: "adjust_volume", delta: -10 },
  );
  assert.equal(parseFeishuCardAction({ action: "adjust_volume", delta: "0" }), null);

  // Feishu cards display Chinese artists in Simplified Chinese even when Spotify returns English/Traditional names.
  const cpopSearch = buildSearchResultsCard({
    kind: "search_results",
    text: "fallback",
    sessionId: "sess_cn",
    query: "爱在西元前",
    tracks: [
      sampleTrack("c1", "愛在西元前", "Jay Chou"),
      sampleTrack("c2", "Yellow", "Coldplay"),
    ],
    page: 0,
    expiresInMinutes: 10,
    needsChoice: true,
  });
  const cpopJson = JSON.stringify(cpopSearch);
  assert.ok(cpopJson.includes("周杰伦"), "Jay Chou should render as 周杰伦 on Feishu cards");
  assert.ok(!cpopJson.includes("Jay Chou"), "raw English alias should be replaced by Simplified Chinese");
  assert.ok(cpopJson.includes("Coldplay"), "non-Chinese artists should stay unchanged");

  // Mood preset buttons render on help cards and empty queue cards, and parse cleanly.
  assert.deepEqual(
    parseFeishuCardAction({ action: "queue_mood", mood: "轻音乐" }),
    { action: "queue_mood", mood: "轻音乐" },
  );
  assert.equal(parseFeishuCardAction({ action: "queue_mood", mood: "" }), null);
  const helpMoodBtn = collectButtons(helpCard).find((btn) => btn.element_id === "btn_mood_1");
  assert.ok(helpMoodBtn, "help card should expose one-click mood preset buttons");
  const emptyQueueMoodBtn = collectButtons(queueCard).find((btn) => btn.element_id === "btn_mood_1");
  assert.ok(emptyQueueMoodBtn, "empty queue card should expose one-click mood preset buttons");

  // Extended multi-platform source switching (Apple Music / KuGou / KuWo) and daily summary card.
  assert.deepEqual(
    parseFeishuCardAction({ action: "switch_source", provider: "apple", query: "晴天" }),
    { action: "switch_source", provider: "apple", query: "晴天" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "switch_source", provider: "kugou", query: "晴天" }),
    { action: "switch_source", provider: "kugou", query: "晴天" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "switch_source", provider: "kuwo", query: "晴天" }),
    { action: "switch_source", provider: "kuwo", query: "晴天" },
  );
  const cpopButtons = collectButtons(cpopSearch).map((btn) => btn.element_id);
  assert.ok(cpopButtons.includes("btn_src_apple"));
  assert.ok(cpopButtons.includes("btn_src_kugou"));
  assert.ok(cpopButtons.includes("btn_src_kuwo"));

  const summaryCard = buildDailySummaryCard(
    {
      totalRequests: 12,
      topTracks: [{ trackName: "晴天", artists: "Jay Chou", count: 3 }],
      topRequesters: [{ requestedByName: "小王", count: 5 }],
    },
    "2026-12-22",
  );
  const summaryJson = JSON.stringify(summaryCard);
  assert.ok(summaryJson.includes("今日办公室点歌总结"));
  assert.ok(summaryJson.includes("周杰伦"));
  assert.ok(summaryJson.includes("小王"));
});

test("builds skip_vote, lyrics, live_radio, devices, automation, status, welcome cards and parses select_static/pinned actions", () => {
  const skipVoteCard = buildSkipVoteCard({
    kind: "skip_vote",
    text: "投票中",
    trackName: "晴天",
    currentVotes: 2,
    requiredVotes: 3,
    voters: ["小林", "小王"],
  });
  assertValidCardButtons(skipVoteCard);
  assert.ok(JSON.stringify(skipVoteCard).includes("跟投一票 (2/3)"));
  assert.equal(toFeishuOutboundReply({
    kind: "skip_vote",
    text: "投票中",
    currentVotes: 1,
    requiredVotes: 3,
    voters: ["小林"],
  }).kind, "card");

  const lyricsCard = buildLyricsCard({
    kind: "lyrics",
    text: "lyrics",
    trackName: "晴天",
    artistName: "周杰伦",
    progressMs: 12_000,
    durationMs: 225_000,
    found: true,
    synced: true,
    lines: [
      { timeMs: 5_000, text: "故事的小黄花" },
      { timeMs: 11_000, text: "从出生那年就飘着" },
      { timeMs: 18_000, text: "童年的荡秋千" },
    ],
    plainLyrics: null,
  });
  assertValidCardButtons(lyricsCard);
  const lyricsJson = JSON.stringify(lyricsCard);
  assert.ok(lyricsJson.includes("▶ **从出生那年就飘着**"));
  assert.ok(lyricsJson.includes("collapsible_panel"));

  const multiImageTrack: SpotifyTrack = {
    ...sampleTrack("t_cover", "稻香"),
    album: {
      name: "魔杰座",
      images: [
        { url: "https://i.scdn.co/image/large-640", width: 640, height: 640 },
        { url: "https://i.scdn.co/image/thumb-64", width: 64, height: 64 },
      ],
    },
  };
  const chosenCover = coverImageUrlForItem(multiImageTrack);
  assert.equal(chosenCover, "https://i.scdn.co/image/thumb-64");
  const announceCard = buildNowPlayingAnnouncementCard(
    multiImageTrack,
    "小林",
    new Map([[chosenCover!, "img_v3_thumb_64"]]),
    { requesterOpenId: "ou_xiaolin", mentionRequester: true, skipVoteThreshold: 3 },
  );
  assertValidCardButtons(announceCard);
  const announceJson = JSON.stringify(announceCard);
  assert.ok(announceJson.includes("img_v3_thumb_64"));
  assert.ok(announceJson.includes('<at id=\\"ou_xiaolin\\"></at>'));
  assert.ok(announceJson.includes("投票切歌"));

  const radioCard = buildLiveRadioCard(
    {
      kind: "radio",
      text: "radio",
      playback: {
        is_playing: true,
        progress_ms: 45_000,
        item: multiImageTrack,
        device: {
          id: "dev1",
          is_active: true,
          is_private_session: false,
          is_restricted: false,
          name: "办公室音箱",
          type: "Computer",
          volume_percent: 35,
        },
      },
      currentlyPlayingRequestedByName: "小林",
      upcoming: [
        { position: 1, item: sampleTrack("u1", "七里香"), requestedByName: "小王", estimatedWaitMs: 120_000 },
      ],
      totalUpcoming: 1,
      skipVoteThreshold: 2,
      currentSkipVotes: 1,
    },
    new Map([[chosenCover!, "img_v3_thumb_64"]]),
  );
  assertValidCardButtons(radioCard);
  const radioJson = JSON.stringify(radioCard);
  assert.ok(radioJson.includes("实时电台大屏"));
  assert.ok(radioJson.includes('"tag":"table"'));
  assert.ok(radioJson.includes('"pinned":"1"'));

  const devicesCard = buildDevicesCard({
    kind: "devices",
    text: "devices",
    isAdmin: true,
    devices: [
      {
        id: "dev1",
        is_active: true,
        is_private_session: false,
        is_restricted: false,
        name: "办公室音箱",
        type: "Computer",
        volume_percent: 40,
      },
      {
        id: "dev2",
        is_active: false,
        is_private_session: false,
        is_restricted: false,
        name: "会议室音响",
        type: "Speaker",
        volume_percent: 60,
      },
    ],
  });
  assertValidCardButtons(devicesCard);
  assert.ok(JSON.stringify(devicesCard).includes("select_static"));

  const automationCard = buildAutomationCard({
    kind: "automation",
    text: "auto",
    isAdmin: true,
    autoPauseSkippedToday: false,
    settings: {
      autoDjEnabled: true,
      autoDjMood: "轻音乐",
      quietHoursEnabled: true,
      quietStart: "12:00",
      quietEnd: "13:30",
      quietVolume: 20,
      autoPauseEnabled: true,
      autoPauseTime: "19:00",
      dailySummaryEnabled: false,
      blockedTerms: [],
    },
  });
  assertValidCardButtons(automationCard);
  assert.ok(JSON.stringify(automationCard).includes("skipTodayAutoPause"));

  const statusCard = buildStatusCard({
    kind: "status",
    text: "status",
    spotifySyncStatus: "fresh",
    spotifySyncLabel: "已同步",
    lastSyncText: "刚刚",
    nextRetryOrCheckText: null,
    platformLabel: "飞书",
    botConnected: true,
    botReconnecting: false,
    botStatusLabel: "已连接",
    queuedMessages: 0,
    droppedMessages: 0,
    skipVoteThreshold: 2,
    skipCooldownSeconds: 30,
    duplicateWindowMinutes: 180,
  });
  assertValidCardButtons(statusCard);

  assertValidCardButtons(buildWelcomeCard("group_added"));
  assertValidCardButtons(buildWelcomeCard("p2p_entered"));

  // Extended action parsing for select_static options and pinned spawn flag.
  assert.deepEqual(
    parseFeishuCardAction({ action: "switch_source", query: "晴天" }, { actionOption: "bilibili" }),
    { action: "switch_source", provider: "bilibili", query: "晴天" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "switch_source", query: "晴天" }, { actionOption: "youtube" }),
    { action: "switch_source", provider: "youtube", query: "晴天" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "queue_mood", pinned: "1" }, { actionOption: "爵士歌单" }),
    { action: "queue_mood", mood: "爵士歌单", spawn: true },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "set_volume" }, { actionOption: "35" }),
    { action: "set_volume", percent: 35 },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "select_device" }, { actionOption: "dev2" }),
    { action: "select_device", deviceId: "dev2" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "toggle_automation", flag: "skipTodayAutoPause" }),
    { action: "toggle_automation", flag: "skipTodayAutoPause" },
  );
  assert.deepEqual(
    parseFeishuCardAction({ action: "show_radio", pinned: "1" }),
    { action: "show_radio", spawn: true },
  );
});
