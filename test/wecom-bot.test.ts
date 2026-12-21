import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import type { EnterChatEvent, EventMessageWith, WsFrame, WsFrameHeaders } from "@wecom/aibot-node-sdk";
import {
  WeComBot,
  stripLeadingWeComMention,
  type WeComChannel,
  type WeComInboundMessage,
} from "../src/wecom-bot.js";
import { toWeComOutboundReply } from "../src/wecom-replies.js";

class FakeWeComChannel implements WeComChannel {
  isConnected = false;
  connectCalls = 0;
  disconnectCalls = 0;
  readonly streamReplies: Array<{ frame: WsFrameHeaders; streamId: string; content: string; finish: boolean }> = [];
  readonly welcomeReplies: Array<{ frame: WsFrameHeaders; text: string }> = [];

  private readonly messageHandlers = new Set<(message: WeComInboundMessage) => void>();
  private readonly enterChatHandlers = new Set<(frame: WsFrame<EventMessageWith<EnterChatEvent>>) => void>();
  private readonly reconnectingHandlers = new Set<() => void>();
  private readonly authenticatedHandlers = new Set<() => void>();
  private readonly disconnectedHandlers = new Set<(reason: string) => void>();
  private readonly errorHandlers = new Set<(error: Error) => void>();

  async connect(): Promise<void> {
    this.connectCalls += 1;
    this.isConnected = true;
    for (const handler of this.authenticatedHandlers) handler();
  }

  disconnect(): void {
    this.disconnectCalls += 1;
    this.isConnected = false;
  }

  onMessage(handler: (message: WeComInboundMessage) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onEnterChat(handler: (frame: WsFrame<EventMessageWith<EnterChatEvent>>) => void): () => void {
    this.enterChatHandlers.add(handler);
    return () => this.enterChatHandlers.delete(handler);
  }

  onReconnecting(handler: () => void): () => void {
    this.reconnectingHandlers.add(handler);
    return () => this.reconnectingHandlers.delete(handler);
  }

  onAuthenticated(handler: () => void): () => void {
    this.authenticatedHandlers.add(handler);
    return () => this.authenticatedHandlers.delete(handler);
  }

  onDisconnected(handler: (reason: string) => void): () => void {
    this.disconnectedHandlers.add(handler);
    return () => this.disconnectedHandlers.delete(handler);
  }

  onError(handler: (error: Error) => void): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  async replyStream(
    frame: WsFrameHeaders,
    streamId: string,
    content: string,
    finish: boolean,
  ): Promise<void> {
    this.streamReplies.push({ frame, streamId, content, finish });
  }

  async replyWelcome(frame: WsFrameHeaders, text: string): Promise<void> {
    this.welcomeReplies.push({ frame, text });
  }

  emitMessage(msg: WeComInboundMessage): void {
    for (const handler of this.messageHandlers) handler(msg);
  }

  emitEnterChat(frame: WsFrame<EventMessageWith<EnterChatEvent>>): void {
    for (const handler of this.enterChatHandlers) handler(frame);
  }
}

test("WeComBot strips mentions, deduplicates messages, sends streaming replies, and greets on enter_chat", async () => {
  assert.equal(stripLeadingWeComMention("@办公唱机 晴天 周杰伦"), "晴天 周杰伦");
  assert.equal(stripLeadingWeComMention("@bot1 @bot2 队列"), "队列");

  const channel = new FakeWeComChannel();
  const seenCommands: Array<{ rawText: string; conversationId: string; userId: string }> = [];
  const bot = new WeComBot({
    botId: "aib_test",
    secret: "secret_test",
    channel,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    pendingTextForMessage: (text) => (text ? `🔎 正在检索 ${text}` : null),
    handler: (rawText, context) => {
      seenCommands.push({
        rawText,
        conversationId: context.conversationId,
        userId: context.userId,
      });
      return `✅ 已收到：${rawText}`;
    },
  });

  await bot.start();
  assert.equal(bot.connectionState.connected, true);

  const frame: WsFrameHeaders = { headers: { req_id: "req_1" } };
  const inbound: WeComInboundMessage = {
    messageId: "msg_1",
    chatId: "wr_group_1",
    chatType: "group",
    senderId: "lisi",
    content: "@办公唱机 晴天 周杰伦",
    frame,
  };
  channel.emitMessage(inbound);
  channel.emitMessage(inbound); // duplicate should be ignored

  await delay(30);
  assert.equal(seenCommands.length, 1);
  assert.deepEqual(seenCommands[0], {
    rawText: "晴天 周杰伦",
    conversationId: "wecom:wr_group_1",
    userId: "lisi",
  });
  assert.equal(channel.streamReplies.length, 2);
  assert.equal(channel.streamReplies[0]!.finish, false);
  assert.equal(channel.streamReplies[1]!.finish, true);
  assert.equal(channel.streamReplies[1]!.content, "✅ 已收到：晴天 周杰伦");
  assert.equal(channel.streamReplies[0]!.streamId, channel.streamReplies[1]!.streamId);

  channel.emitEnterChat({
    headers: { req_id: "req_enter" },
    body: {
      msgid: "ev_1",
      create_time: 1,
      aibotid: "aib_test",
      chattype: "single",
      from: { userid: "lisi" },
      msgtype: "event",
      event: { eventtype: "enter_chat" as never },
    },
  });
  await delay(10);
  assert.equal(channel.welcomeReplies.length, 1);
  assert.ok(channel.welcomeReplies[0]!.text.includes("办公唱机"));

  await bot.stop();
  assert.equal(bot.connectionState.status, "stopped");
});

test("WeComBot blocks single-chat messages when allowDirectMessages is false and formats Markdown replies", async () => {
  const channel = new FakeWeComChannel();
  let calls = 0;
  const bot = new WeComBot({
    botId: "aib_dm",
    secret: "secret_dm",
    allowDirectMessages: false,
    channel,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    handler: () => {
      calls += 1;
      return "ok";
    },
  });
  await bot.start();
  channel.emitMessage({
    messageId: "dm_1",
    chatId: "zhangsan",
    chatType: "single",
    senderId: "zhangsan",
    content: "晴天",
    frame: { headers: { req_id: "req_dm" } },
  });
  await delay(20);
  assert.equal(calls, 0);
  await bot.stop();

  const md = toWeComOutboundReply({
    kind: "help",
    text: "plain",
    isAdmin: true,
  });
  assert.ok(md.includes("Apple Music"));
  assert.ok(md.includes("管理员命令"));
});
