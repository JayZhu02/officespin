import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import type {
  EventMessageWith,
  TemplateCard,
  TemplateCardEventData,
  WsFrame,
  WsFrameHeaders,
} from "@wecom/aibot-node-sdk";
import { WeComBot, type WeComChannel, type WeComInboundMessage } from "../src/wecom-bot.js";
import {
  buildWeComHelpCard,
  buildWeComSearchCard,
  buildWeComSkipConfirmCard,
  parseWeComCardActionKey,
} from "../src/wecom-cards.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

function sampleTrack(id: string, name: string, artist = "Jay Chou"): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: 230_000,
    explicit: false,
    artists: [{ id: `a_${id}`, name: artist }],
    album: { name: "范特西" },
  };
}

test("builds WeCom interactive button_interaction cards and parses action keys", () => {
  const searchCard = buildWeComSearchCard(
    {
      kind: "search_results",
      text: "fallback",
      sessionId: "sess_99",
      query: "爱在西元前",
      tracks: [sampleTrack("t1", "愛在西元前", "Jay Chou")],
      expiresInMinutes: 10,
      needsChoice: true,
    },
    "task_search_1",
  );
  assert.equal(searchCard.card_type, "button_interaction");
  assert.equal(searchCard.task_id, "task_search_1");
  assert.ok(JSON.stringify(searchCard).includes("周杰伦"));
  assert.equal(searchCard.button_list?.length, 2);

  assert.deepEqual(parseWeComCardActionKey("select:sess_99:1"), {
    action: "select_track",
    sessionId: "sess_99",
    index: 1,
  });
  assert.deepEqual(parseWeComCardActionKey("cancel:sess_99"), {
    action: "cancel_search",
    sessionId: "sess_99",
  });
  assert.deepEqual(parseWeComCardActionKey("mood:轻音乐"), {
    action: "queue_mood",
    mood: "轻音乐",
  });
  assert.equal(parseWeComCardActionKey("mood:unknown"), null);
  assert.deepEqual(parseWeComCardActionKey("skip_track"), { action: "skip_track" });
  assert.deepEqual(parseWeComCardActionKey("confirm_skip"), { action: "confirm_skip" });
  assert.deepEqual(parseWeComCardActionKey("page:sess_99:1"), {
    action: "page_search",
    sessionId: "sess_99",
    page: 1,
  });

  // Paginated search card (8 tracks -> page 0 has 1-5 + 换一批; page 1 has 6-8 + 上一批).
  const manyTracks = Array.from({ length: 8 }, (_, idx) => sampleTrack(`t${idx + 1}`, `Song ${idx + 1}`));
  const page0Card = buildWeComSearchCard({
    kind: "search_results",
    text: "fallback",
    sessionId: "sess_page",
    query: "周杰伦",
    tracks: manyTracks,
    page: 0,
    expiresInMinutes: 10,
    needsChoice: true,
  });
  assert.equal(page0Card.button_list?.length, 6);
  assert.equal(page0Card.button_list?.[5]?.key, "page:sess_page:1");
  const page1Card = buildWeComSearchCard({
    kind: "search_results",
    text: "fallback",
    sessionId: "sess_page",
    query: "周杰伦",
    tracks: manyTracks,
    page: 1,
    expiresInMinutes: 10,
    needsChoice: true,
  });
  assert.equal(page1Card.button_list?.length, 4);
  assert.equal(page1Card.button_list?.[0]?.key, "select:sess_page:6");
  assert.equal(page1Card.button_list?.[3]?.key, "page:sess_page:0");

  const skipConfirm = buildWeComSkipConfirmCard("task_skip_1");
  assert.equal(skipConfirm.button_list?.[0]?.key, "confirm_skip");

  const helpCard = buildWeComHelpCard({ kind: "help", text: "help", isAdmin: true }, "task_help_1");
  assert.equal(helpCard.button_list?.length, 5);
});

test("WeComBot replies with template cards and updates them in place on template_card_event", async () => {
  const sentCards: TemplateCard[] = [];
  const updatedCards: TemplateCard[] = [];
  let messageCb: ((message: WeComInboundMessage) => void) | undefined;
  let cardEventCb: ((frame: WsFrame<EventMessageWith<TemplateCardEventData>>) => void) | undefined;

  const channel: WeComChannel = {
    isConnected: true,
    connect: async () => undefined,
    disconnect: () => undefined,
    onMessage: (cb) => {
      messageCb = cb;
      return () => undefined;
    },
    onTemplateCardEvent: (cb) => {
      cardEventCb = cb;
      return () => undefined;
    },
    onReconnecting: () => () => undefined,
    onAuthenticated: () => () => undefined,
    onDisconnected: () => () => undefined,
    onError: () => () => undefined,
    replyStream: async () => undefined,
    replyTemplateCard: async (_frame: WsFrameHeaders, card: TemplateCard) => {
      sentCards.push(card);
    },
    updateTemplateCard: async (_frame: WsFrameHeaders, card: TemplateCard) => {
      updatedCards.push(card);
    },
  };

  const bot = new WeComBot({
    botId: "aib_card",
    secret: "secret_card",
    channel,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    handler: () => ({
      kind: "card",
      card: buildWeComHelpCard({ kind: "help", text: "help", isAdmin: false }, "task_1"),
      fallbackText: "help",
    }),
    cardActionHandler: async (ctx) => ({
      card_type: "button_interaction",
      task_id: ctx.taskId,
      main_title: { title: `已处理 ${ctx.eventKey}` },
    }),
  });

  await bot.start();
  messageCb!({
    messageId: "m1",
    chatId: "wr_1",
    chatType: "group",
    senderId: "u1",
    content: "帮助",
    frame: { headers: { req_id: "r1" } },
  });
  await delay(20);
  assert.equal(sentCards.length, 1);

  cardEventCb!({
    headers: { req_id: "r2" },
    body: {
      msgid: "ev2",
      create_time: 1,
      aibotid: "aib_card",
      chatid: "wr_1",
      chattype: "group",
      from: { userid: "u1" },
      msgtype: "event",
      event: {
        eventtype: "template_card_event" as never,
        event_key: "show_queue",
        task_id: "task_1",
      },
    },
  });
  await delay(20);
  assert.equal(updatedCards.length, 1);
  assert.equal(updatedCards[0]?.main_title?.title, "已处理 show_queue");
  assert.equal(updatedCards[0]?.task_id, "task_1");

  await bot.stop();
});
