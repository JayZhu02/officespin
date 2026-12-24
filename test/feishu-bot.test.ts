import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import type {
  CardActionEvent,
  NormalizedMessage,
  SendInput,
  SendOptions,
  SendResult,
  WSConnectionStatus,
} from "@larksuiteoapi/node-sdk";

import { UserVisibleError } from "../src/errors.js";
import {
  extractTextFromRawFeishuMessageBody,
  FeishuBot,
  type FeishuBotLogger,
  type FeishuBotMenuEvent,
  type FeishuCardActionContext,
  type FeishuChannel,
  type FeishuLogMetadata,
  type FeishuReactionEvent,
  type FeishuWelcomeEvent,
} from "../src/feishu-bot.js";
import {
  buildNoticeCard,
  type FeishuCard2,
  type FeishuCardCallbackResponse,
} from "../src/feishu-cards.js";

type MessageHandler = (message: NormalizedMessage) => void | Promise<void>;
type ErrorHandler = (error: Error) => void;
type LifecycleHandler = () => void;
type CardActionHandler = (
  event: CardActionEvent,
) => FeishuCardCallbackResponse | void | Promise<FeishuCardCallbackResponse | void>;

interface SentMessage {
  to: string;
  input: SendInput;
  options?: SendOptions;
}

class FakeChannel implements FeishuChannel {
  connectCalls = 0;
  disconnectCalls = 0;
  forceDisconnectCalls = 0;
  failCardSends = false;
  status: WSConnectionStatus | undefined = {
    state: "idle",
    reconnectAttempts: 0,
  };
  readonly sent: SentMessage[] = [];
  readonly patchedCards: Array<{ messageId: string; card: FeishuCard2 }> = [];
  readonly deletedMessages: string[] = [];
  readonly addedReactions: Array<{ messageId: string; emojiType: string }> = [];
  readonly quotedMessages = new Map<string, string>();
  patchFailuresRemaining = 0;
  resolveUserNameImpl?: (openId: string, chatId?: string) => Promise<string | undefined>;
  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly errorHandlers = new Set<ErrorHandler>();
  private readonly reconnectingHandlers = new Set<LifecycleHandler>();
  private readonly reconnectedHandlers = new Set<LifecycleHandler>();
  private readonly welcomeHandlers = new Set<(event: FeishuWelcomeEvent) => void | Promise<void>>();
  private readonly botMenuHandlers = new Set<(event: FeishuBotMenuEvent) => void | Promise<void>>();
  private readonly reactionHandlers = new Set<(event: FeishuReactionEvent) => void | Promise<void>>();
  private cardActionHandler: CardActionHandler | undefined;

  async connect(): Promise<void> {
    this.connectCalls += 1;
    this.status = { state: "connected", reconnectAttempts: 0 };
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1;
    this.status = { state: "idle", reconnectAttempts: 0 };
  }

  forceDisconnect(): void {
    this.forceDisconnectCalls += 1;
    this.status = { state: "idle", reconnectAttempts: 0 };
  }

  getConnectionStatus(): WSConnectionStatus | undefined {
    return this.status;
  }

  on(name: "message", handler: MessageHandler): () => void;
  on(name: "error", handler: ErrorHandler): () => void;
  on(
    name: "reconnecting" | "reconnected",
    handler: LifecycleHandler,
  ): () => void;
  on(
    name: "message" | "error" | "reconnecting" | "reconnected",
    handler: MessageHandler | ErrorHandler | LifecycleHandler,
  ): () => void {
    if (name === "message") {
      const typed = handler as MessageHandler;
      this.messageHandlers.add(typed);
      return () => {
        this.messageHandlers.delete(typed);
      };
    }
    if (name === "error") {
      const typed = handler as ErrorHandler;
      this.errorHandlers.add(typed);
      return () => {
        this.errorHandlers.delete(typed);
      };
    }
    const handlers = name === "reconnecting"
      ? this.reconnectingHandlers
      : this.reconnectedHandlers;
    const typed = handler as LifecycleHandler;
    handlers.add(typed);
    return () => {
      handlers.delete(typed);
    };
  }

  onCardAction(handler: CardActionHandler): () => void {
    this.cardActionHandler = handler;
    return () => {
      if (this.cardActionHandler === handler) {
        this.cardActionHandler = undefined;
      }
    };
  }

  onWelcome(handler: (event: FeishuWelcomeEvent) => void | Promise<void>): () => void {
    this.welcomeHandlers.add(handler);
    return () => {
      this.welcomeHandlers.delete(handler);
    };
  }

  onBotMenu(handler: (event: FeishuBotMenuEvent) => void | Promise<void>): () => void {
    this.botMenuHandlers.add(handler);
    return () => {
      this.botMenuHandlers.delete(handler);
    };
  }

  onReaction(handler: (event: FeishuReactionEvent) => void | Promise<void>): () => void {
    this.reactionHandlers.add(handler);
    return () => {
      this.reactionHandlers.delete(handler);
    };
  }

  async getMessageText(messageId: string): Promise<string | undefined> {
    return this.quotedMessages.get(messageId);
  }

  async addReaction(messageId: string, emojiType: string): Promise<string | undefined> {
    this.addedReactions.push({ messageId, emojiType });
    return `react-${this.addedReactions.length}`;
  }

  emitWelcome(event: FeishuWelcomeEvent): void {
    for (const handler of this.welcomeHandlers) void handler(event);
  }

  emitBotMenu(event: FeishuBotMenuEvent): void {
    for (const handler of this.botMenuHandlers) void handler(event);
  }

  emitReaction(event: FeishuReactionEvent): void {
    for (const handler of this.reactionHandlers) void handler(event);
  }

  async send(
    to: string,
    input: SendInput,
    options?: SendOptions,
  ): Promise<SendResult> {
    if ("card" in input && this.failCardSends) {
      throw new Error("card rejected");
    }
    this.sent.push({ to, input, options });
    return { messageId: `reply-${this.sent.length}` };
  }

  async sendToUser(
    openId: string,
    input: SendInput,
    options?: SendOptions,
  ): Promise<SendResult> {
    if ("card" in input && this.failCardSends) {
      throw new Error("card rejected");
    }
    this.sent.push({ to: openId, input, options });
    return { messageId: `user-reply-${this.sent.length}` };
  }

  async patchCard(messageId: string, card: FeishuCard2): Promise<void> {
    if (this.patchFailuresRemaining > 0) {
      this.patchFailuresRemaining -= 1;
      throw new Error("TLS socket reset");
    }
    this.patchedCards.push({ messageId, card });
  }

  async deleteMessage(messageId: string): Promise<void> {
    this.deletedMessages.push(messageId);
  }

  async resolveUserName(openId: string, chatId?: string): Promise<string | undefined> {
    return this.resolveUserNameImpl?.(openId, chatId);
  }

  async emitCardAction(
    event: CardActionEvent,
  ): Promise<FeishuCardCallbackResponse | void> {
    if (!this.cardActionHandler) return undefined;
    return this.cardActionHandler(event);
  }

  emitMessage(message: NormalizedMessage): void {
    for (const handler of this.messageHandlers) void handler(message);
  }

  emitReconnecting(): void {
    this.status = { state: "reconnecting", reconnectAttempts: 1 };
    for (const handler of this.reconnectingHandlers) handler();
  }

  emitReconnected(): void {
    this.status = { state: "connected", reconnectAttempts: 0 };
    for (const handler of this.reconnectedHandlers) handler();
  }

  emitError(error: Error): void {
    for (const handler of this.errorHandlers) handler(error);
  }
}

interface CapturedLog {
  level: "info" | "warn" | "error";
  message: string;
  metadata?: FeishuLogMetadata;
}

class CapturingLogger implements FeishuBotLogger {
  readonly records: CapturedLog[] = [];

  info(message: string, metadata?: FeishuLogMetadata): void {
    this.records.push({ level: "info", message, metadata });
  }

  warn(message: string, metadata?: FeishuLogMetadata): void {
    this.records.push({ level: "warn", message, metadata });
  }

  error(message: string, metadata?: FeishuLogMetadata): void {
    this.records.push({ level: "error", message, metadata });
  }
}

test("uses WebSocket Channel policy, namespaced context, and original-message replies", async () => {
  const channel = new FakeChannel();
  let factoryOptions: unknown;
  let receivedContext: unknown;
  const bot = new FeishuBot({
    appId: "cli_factory",
    appSecret: "factory-secret",
    connectionStatePollMs: 60_000,
    handshakeTimeoutMs: 2_500,
    handler(_text, context) {
      receivedContext = context;
      return "reply";
    },
    channelFactory(options) {
      factoryOptions = options;
      return channel;
    },
  });

  assert.deepEqual(factoryOptions, {
    appId: "cli_factory",
    appSecret: "factory-secret",
    transport: "websocket",
    handshakeTimeoutMs: 2_500,
    requireMention: true,
    dmMode: "open",
  });

  await bot.connect();
  channel.emitMessage(message("message-1", "点歌"));
  await waitFor(() => bot.queuedMessageCount === 0 && channel.sent.length === 1);

  assert.deepEqual(receivedContext, {
    platform: "feishu",
    userId: "ou_sender",
    userName: "Tester",
    conversationId: "feishu:chat-default",
  });
  assert.deepEqual(channel.sent[0], {
    to: "chat-default",
    input: { text: "reply" },
    options: { replyTo: "message-1" },
  });
  assert.equal(channel.connectCalls, 1);
  await bot.disconnect();
  assert.equal(channel.disconnectCalls, 1);
});

test("honors configurable group mention and direct-message policies", async () => {
  const channel = new FakeChannel();
  const logger = new CapturingLogger();
  const handled: string[] = [];
  let factoryOptions: unknown;
  const bot = new FeishuBot({
    appId: "cli_policy",
    appSecret: "policy-secret",
    requireMention: false,
    allowDirectMessages: false,
    connectionStatePollMs: 60_000,
    logger,
    handler(text) {
      handled.push(text);
      return "ok";
    },
    channelFactory(options) {
      factoryOptions = options;
      return channel;
    },
  });

  assert.deepEqual(factoryOptions, {
    appId: "cli_policy",
    appSecret: "policy-secret",
    transport: "websocket",
    handshakeTimeoutMs: 15_000,
    requireMention: false,
    dmMode: "disabled",
  });

  await bot.start();
  channel.emitMessage(message("group-without-mention", "group command", {
    mentionedBot: false,
  }));
  channel.emitMessage(message("disabled-direct-message", "direct command", {
    chatType: "p2p",
    mentionedBot: false,
  }));
  await waitFor(() => bot.queuedMessageCount === 0 && channel.sent.length === 1);

  assert.deepEqual(handled, ["group command"]);
  assert.equal(eventCount(logger, "FEISHU_MESSAGE_DIRECT_MESSAGES_DISABLED"), 1);
  await bot.stop();
});

test("force-closes a channel whose initial handshake fails", async () => {
  class FailingChannel extends FakeChannel {
    override async connect(): Promise<void> {
      this.connectCalls += 1;
      this.status = { state: "connecting", reconnectAttempts: 1 };
      throw new Error("handshake failed");
    }
  }

  const channel = new FailingChannel();
  const bot = new FeishuBot({
    appId: "cli_failure",
    appSecret: "failure-secret",
    channel,
    connectionStatePollMs: 60_000,
    handler: () => "ok",
  });

  await assert.rejects(bot.start(), /handshake failed/);
  assert.equal(channel.disconnectCalls, 1);
  assert.equal(channel.forceDisconnectCalls, 1);
  assert.equal(bot.connectionState.status, "stopped");
});

test("serializes globally, filters unsupported messages, and deduplicates deliveries", async () => {
  const channel = new FakeChannel();
  const handled: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const bot = new FeishuBot({
    appId: "cli_test",
    appSecret: "secret",
    channel,
    connectionStatePollMs: 60_000,
    async handler(text) {
      handled.push(`start:${text}`);
      if (text === "one") await firstGate;
      handled.push(`end:${text}`);
      return "ok";
    },
  });

  await bot.start();
  channel.emitMessage(message("group-no-mention", "ignored", {
    mentionedBot: false,
  }));
  channel.emitMessage(message("image", "ignored", {
    rawContentType: "image",
  }));
  channel.emitMessage(message("message-1", "one", { chatId: "chat-a" }));
  channel.emitMessage(message("message-2", "two", {
    chatId: "chat-b",
    chatType: "p2p",
    mentionedBot: false,
  }));
  channel.emitMessage(message("message-2", "duplicate"));

  assert.equal(bot.queuedMessageCount, 2);
  await waitFor(() => handled.length === 1);
  assert.deepEqual(handled, ["start:one"]);
  releaseFirst();
  await waitFor(() => bot.queuedMessageCount === 0);

  assert.deepEqual(handled, [
    "start:one",
    "end:one",
    "start:two",
    "end:two",
  ]);
  assert.equal(channel.sent.length, 2);
  await bot.stop();
});

test("reflects repeated SDK reconnect cycles without starting another loop", async () => {
  const channel = new FakeChannel();
  const logger = new CapturingLogger();
  const bot = new FeishuBot({
    appId: "cli_test",
    appSecret: "secret",
    channel,
    logger,
    connectionStatePollMs: 60_000,
    handler: () => "ok",
  });

  await bot.start();
  assert.deepEqual(bot.connectionState, {
    connected: true,
    reconnecting: false,
    queuedMessages: 0,
    droppedMessages: 0,
    status: "connected",
  });

  for (let cycle = 0; cycle < 3; cycle += 1) {
    channel.emitReconnecting();
    assert.equal(bot.connectionStatus, "reconnecting");
    channel.emitReconnected();
    assert.equal(bot.connectionStatus, "connected");
  }

  assert.equal(channel.connectCalls, 1);
  assert.equal(eventCount(logger, "FEISHU_CONNECTION_INTERRUPTED"), 3);
  assert.equal(eventCount(logger, "FEISHU_CONNECTION_RECONNECTING"), 3);
  assert.equal(eventCount(logger, "FEISHU_CONNECTION_RECOVERED"), 3);
  await bot.stop();
});

test("bounds overload work and rate-limits busy replies per chat", async (context) => {
  const channel = new FakeChannel();
  const logger = new CapturingLogger();
  let now = 1_000;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const handled: string[] = [];
  const bot = new FeishuBot({
    appId: "cli_test",
    appSecret: "secret",
    channel,
    logger,
    connectionStatePollMs: 60_000,
    maxQueuedMessages: 1,
    busyReplyCooldownMs: 60_000,
    now: () => now,
    async handler(text) {
      handled.push(text);
      if (text === "hold") await firstGate;
      return "ok";
    },
  });
  let stopped = false;
  context.after(async () => {
    releaseFirst();
    if (!stopped) await bot.stop();
  });

  await bot.start();
  channel.emitMessage(message("hold", "hold", { chatId: "chat-a" }));
  await waitFor(() => handled.length === 1);
  channel.emitMessage(message("drop-a1", "drop", { chatId: "chat-a" }));
  channel.emitMessage(message("drop-a2", "drop", { chatId: "chat-a" }));
  channel.emitMessage(message("drop-b1", "drop", { chatId: "chat-b" }));

  await waitFor(() => busyReplies(channel).length === 2);
  assert.deepEqual(bot.connectionState, {
    connected: true,
    reconnecting: false,
    queuedMessages: 1,
    droppedMessages: 3,
    status: "connected",
  });
  assert.equal(
    busyReplies(channel).filter((sent) => sent.to === "chat-a").length,
    1,
  );
  assert.equal(
    busyReplies(channel).filter((sent) => sent.to === "chat-b").length,
    1,
  );

  now += 60_001;
  channel.emitMessage(message("drop-a3", "drop", { chatId: "chat-a" }));
  await waitFor(() => busyReplies(channel).length === 3);
  assert.equal(bot.connectionState.droppedMessages, 4);

  releaseFirst();
  await waitFor(() => bot.queuedMessageCount === 0);
  assert.deepEqual(handled, ["hold"]);
  assert.equal(eventCount(logger, "FEISHU_MESSAGE_OVERLOAD"), 1);
  assert.equal(eventCount(logger, "FEISHU_MESSAGE_OVERLOAD_SUMMARY"), 1);
  await bot.stop();
  stopped = true;
});

test("hashes identifiers and redacts credentials and URLs from logs", async () => {
  const raw = {
    appId: "cli_private_app",
    appSecret: "private-app-secret",
    messageId: "private-message-id",
    chatId: "private-chat-id",
    senderId: "private-open-id",
  };
  const channel = new FakeChannel();
  const logger = new CapturingLogger();
  const bot = new FeishuBot({
    appId: raw.appId,
    appSecret: raw.appSecret,
    channel,
    logger,
    connectionStatePollMs: 60_000,
    handler() {
      throw new Error(
        `${raw.messageId} ${raw.chatId} ${raw.senderId} ${raw.appSecret} `
        + "https://open.feishu.cn/private",
      );
    },
  });

  await bot.start();
  channel.emitMessage(message(raw.messageId, "command", {
    chatId: raw.chatId,
    senderId: raw.senderId,
  }));
  await waitFor(() => bot.queuedMessageCount === 0);
  channel.emitError(new Error(`${raw.appSecret} token=private-token`));
  await bot.stop();

  const serialized = JSON.stringify(logger.records);
  for (const value of Object.values(raw)) {
    assert.equal(serialized.includes(value), false, `raw value leaked: ${value}`);
  }
  assert.equal(serialized.includes("private-token"), false);
  assert.equal(serialized.includes("https://open.feishu.cn/private"), false);

  const processing = logger.records.find(
    (record) => record.metadata?.eventCode === "FEISHU_MESSAGE_PROCESSING",
  );
  assert.match(String(processing?.metadata?.messageId), /^id_[a-f0-9]{16}$/);
  assert.match(String(processing?.metadata?.chatId), /^id_[a-f0-9]{16}$/);
  assert.match(String(processing?.metadata?.userId), /^id_[a-f0-9]{16}$/);
  for (const record of logger.records) {
    assert.match(
      String(record.metadata?.timestamp),
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
  }
});

test("sends interactive cards and falls back to plain text if card send fails", async () => {
  const channel = new FakeChannel();
  const logger = new CapturingLogger();
  const card = buildNoticeCard("搜索结果", "1. 晴天");
  const bot = new FeishuBot({
    appId: "cli_card",
    appSecret: "card-secret",
    connectionStatePollMs: 60_000,
    logger,
    channel,
    handler: () => ({
      kind: "card",
      card,
      fallbackText: "1. 晴天",
    }),
  });

  await bot.start();
  channel.emitMessage(message("msg-card-1", "点歌 晴天"));
  await waitFor(() => channel.sent.length === 1);
  assert.deepEqual(channel.sent[0], {
    to: "chat-default",
    input: { card },
    options: { replyTo: "msg-card-1" },
  });

  channel.failCardSends = true;
  channel.emitMessage(message("msg-card-2", "点歌 晴天"));
  await waitFor(() => channel.sent.length === 2);
  assert.deepEqual(channel.sent[1], {
    to: "chat-default",
    input: { text: "1. 晴天" },
    options: { replyTo: "msg-card-2" },
  });
  assert.equal(eventCount(logger, "FEISHU_CARD_SEND_FALLBACK"), 1);

  await bot.stop();
});

test("handles inline card.action.trigger responses and remembers sender display names", async () => {
  const channel = new FakeChannel();
  const captured: FeishuCardActionContext[] = [];
  const updatedCard = buildNoticeCard("✅ 已加入队列", "晴天");
  const bot = new FeishuBot({
    appId: "cli_action",
    appSecret: "action-secret",
    connectionStatePollMs: 60_000,
    channel,
    handler: () => "ok",
    cardActionHandler: (context) => {
      captured.push(context);
      return {
        toast: { type: "success", content: "已加入队列" },
        card: { type: "raw", data: updatedCard },
      };
    },
  });

  await bot.start();
  channel.emitMessage(message("msg-name-1", "点歌 晴天", {
    senderId: "ou_alice",
    senderName: "Alice",
  }));
  await waitFor(() => channel.sent.length === 1);

  const response = await channel.emitCardAction({
    messageId: "om_card_1",
    chatId: "oc_group_1",
    operator: { openId: "ou_alice" },
    action: {
      tag: "button",
      value: { action: "select_track", sessionId: "s1", index: "1" },
    },
  });

  assert.equal(captured.length, 1);
  assert.equal(captured[0]!.userName, "Alice");
  assert.equal(captured[0]!.conversationId, "feishu:oc_group_1");
  assert.deepEqual(response, {
    toast: { type: "success", content: "已加入队列" },
    card: { type: "raw", data: updatedCard },
  });
  await bot.stop();
});

test("returns processing card on slow card actions and patches final card asynchronously on stop", async () => {
  const channel = new FakeChannel();
  const logger = new CapturingLogger();
  let mode: "success" | "failure" = "success";
  let releaseSlowAction!: () => void;

  const bot = new FeishuBot({
    appId: "cli_slow_card",
    appSecret: "slow-secret",
    connectionStatePollMs: 60_000,
    cardActionInlineTimeoutMs: 25,
    logger,
    channel,
    handler: () => "ok",
    cardActionHandler: async () => {
      await new Promise<void>((resolve) => {
        releaseSlowAction = resolve;
      });
      if (mode === "failure") {
        throw new UserVisibleError("该歌曲在当前地区不可播", "TRACK_UNPLAYABLE");
      }
      return {
        toast: { type: "success", content: "已入队" },
        card: { type: "raw", data: buildNoticeCard("✅ 已加入队列", "稻香", "green") },
      };
    },
  });

  await bot.start();
  const immediate = await channel.emitCardAction({
    messageId: "om_slow_1",
    chatId: "oc_group_1",
    operator: { openId: "ou_bob" },
    action: { tag: "button", value: { action: "select_track", sessionId: "s1", index: "1" } },
  });
  assert.equal(immediate?.toast?.type, "info");
  assert.equal(immediate?.card?.data.header.title.content, "⏳ 处理中");
  assert.equal(channel.patchedCards.length, 0);

  releaseSlowAction();
  const stopPromise = bot.stop();
  await stopPromise;

  assert.equal(channel.patchedCards.length, 1);
  assert.equal(channel.patchedCards[0]!.messageId, "om_slow_1");
  assert.equal(channel.patchedCards[0]!.card.header.title.content, "✅ 已加入队列");
  assert.equal(eventCount(logger, "FEISHU_CARD_ACTION_DEFERRED"), 1);

  // Also test slow action failure patching an error notice card.
  mode = "failure";
  await bot.start();
  await channel.emitCardAction({
    messageId: "om_slow_2",
    chatId: "oc_group_1",
    operator: { openId: "ou_bob" },
    action: { tag: "button", value: { action: "select_track", sessionId: "s2", index: "1" } },
  });
  releaseSlowAction();
  await bot.stop();

  assert.equal(channel.patchedCards.length, 2);
  assert.equal(channel.patchedCards[1]!.messageId, "om_slow_2");
  assert.equal(channel.patchedCards[1]!.card.header.title.content, "操作失败");
});

test("resolves Feishu open_id via channel.resolveUserName, caches it, and falls back safely", async () => {
  const channel = new FakeChannel();
  let lookupCalls = 0;
  channel.resolveUserNameImpl = async (openId) => {
    lookupCalls += 1;
    if (openId === "ou_jay") return "Jay";
    if (openId === "ou_fail") throw new Error("scope denied");
    return undefined;
  };

  const textUsers: string[] = [];
  const cardUsers: string[] = [];
  const bot = new FeishuBot({
    appId: "cli_resolve",
    appSecret: "resolve-secret",
    connectionStatePollMs: 60_000,
    channel,
    handler(_text, context) {
      textUsers.push(context.userName);
      return "ok";
    },
    cardActionHandler(context) {
      cardUsers.push(context.userName);
      return { toast: { type: "success", content: "ok" } };
    },
  });

  await bot.start();
  channel.emitMessage(message("msg-resolve-1", "点歌 稻香", {
    senderId: "ou_jay",
    senderName: undefined,
  }));
  await waitFor(() => textUsers.length === 1);
  assert.equal(textUsers[0], "Jay");
  assert.equal(lookupCalls, 1);

  // Card action for the same user reuses the cached name without calling resolveUserName again.
  await channel.emitCardAction({
    messageId: "om_resolve_1",
    chatId: "chat-default",
    operator: { openId: "ou_jay" },
    action: { tag: "button", value: { action: "select_track", sessionId: "s1", index: "1" } },
  });
  assert.deepEqual(cardUsers, ["Jay"]);
  assert.equal(lookupCalls, 1);

  // Failing or empty lookup falls back to "飞书群友".
  await channel.emitCardAction({
    messageId: "om_resolve_2",
    chatId: "chat-default",
    operator: { openId: "ou_fail" },
    action: { tag: "button", value: { action: "select_track", sessionId: "s2", index: "1" } },
  });
  await channel.emitCardAction({
    messageId: "om_resolve_3",
    chatId: "chat-default",
    operator: { openId: "ou_missing" },
    action: { tag: "button", value: { action: "select_track", sessionId: "s3", index: "1" } },
  });
  assert.deepEqual(cardUsers, ["Jay", "飞书群友", "飞书群友"]);
  assert.equal(lookupCalls, 3);

  await bot.stop();
});

test("dispatches empty text when the bot is explicitly mentioned so help cards can reply", async () => {
  const channel = new FakeChannel();
  const logger = new CapturingLogger();
  const received: string[] = [];
  const bot = new FeishuBot({
    appId: "cli_empty_mention",
    appSecret: "empty-secret",
    connectionStatePollMs: 60_000,
    logger,
    channel,
    handler(text) {
      received.push(text);
      return "help card";
    },
  });

  await bot.start();
  channel.emitMessage(message("empty-mention", "   ", {
    rawContentType: "text",
    mentionedBot: true,
  }));
  // Direct message with empty text and no bot mention should still be rejected as invalid.
  channel.emitMessage(message("empty-dm", "   ", {
    chatType: "p2p",
    rawContentType: "text",
    mentionedBot: false,
  }));
  await waitFor(() => bot.queuedMessageCount === 0 && channel.sent.length === 1);

  assert.deepEqual(received, [""]);
  assert.equal(eventCount(logger, "FEISHU_MESSAGE_INVALID"), 1);
  await bot.stop();
});

test("accepts post rich-text messages, sends pending search cards patched in place, and forwards thread replies & form_value", async () => {
  const channel = new FakeChannel();
  const received: string[] = [];
  const cardContexts: FeishuCardActionContext[] = [];
  const bot = new FeishuBot({
    appId: "cli_rich",
    appSecret: "rich-secret",
    connectionStatePollMs: 60_000,
    replyInThread: true,
    channel,
    pendingCardForMessage: (text) => (text.includes("晴天") ? buildNoticeCard("搜歌中", text) : null),
    handler(text) {
      received.push(text);
      return {
        kind: "card",
        card: buildNoticeCard("最终结果", text),
        fallbackText: text,
      };
    },
    cardActionHandler(ctx) {
      cardContexts.push(ctx);
      return { toast: { type: "info", content: "ok" } };
    },
  });

  await bot.start();
  channel.emitMessage(message(
    "post-msg-1",
    "晴天 [Spotify](https://open.spotify.com/track/abc123)",
    { rawContentType: "post", mentionedBot: true },
  ));
  await waitFor(() => channel.patchedCards.length === 1);

  assert.deepEqual(received, ["晴天 https://open.spotify.com/track/abc123"]);
  assert.equal(channel.sent.length, 1);
  assert.deepEqual(channel.sent[0]!.options, { replyTo: "post-msg-1", replyInThread: true });
  assert.equal(channel.patchedCards[0]!.messageId, "reply-1");
  assert.equal(channel.patchedCards[0]!.card.header.title.content, "最终结果");

  await channel.emitCardAction({
    messageId: "om_form_1",
    chatId: "chat-default",
    operator: { openId: "ou_sender", name: "Tester" },
    action: { tag: "button", value: { action: "form_search" } },
    raw: { action: { form_value: { query: "夜曲" } } },
  });
  assert.equal(cardContexts.length, 1);
  assert.deepEqual(cardContexts[0]!.formValue, { query: "夜曲" });

  await bot.stop();
});

test("retries transient patchCard failures once and deletes orphaned placeholder cards on fallback", async () => {
  const channel = new FakeChannel();
  const bot = new FeishuBot({
    appId: "cli_retry",
    appSecret: "secret",
    channel,
    logger: new CapturingLogger(),
    pendingCardForMessage: () => buildNoticeCard("🔎 正在搜歌…", "搜索中", "wathet"),
    handler: () => ({
      kind: "card",
      card: buildNoticeCard("最终结果", "OK", "green"),
      fallbackText: "OK",
    }),
  });
  await bot.start();

  // Single transient failure should succeed on retry without deleting or sending a duplicate card.
  channel.patchFailuresRemaining = 1;
  channel.emitMessage(message("m_retry_ok", "晴天"));
  await waitFor(() => channel.patchedCards.length === 1);
  assert.equal(channel.sent.length, 1);
  assert.equal(channel.deletedMessages.length, 0);

  // Persistent patch failure should delete the orphaned placeholder and fall back to a fresh reply card.
  channel.patchFailuresRemaining = 5;
  channel.emitMessage(message("m_retry_fail", "稻香"));
  await waitFor(() => channel.sent.length === 3);
  assert.deepEqual(channel.deletedMessages, ["reply-2"]);

  await bot.stop();
});

function message(
  messageId: string,
  content: string,
  overrides: Partial<NormalizedMessage> = {},
): NormalizedMessage {
  return {
    messageId,
    chatId: "chat-default",
    chatType: "group",
    senderId: "ou_sender",
    senderName: "Tester",
    content,
    rawContentType: "text",
    resources: [],
    mentions: [],
    mentionAll: false,
    mentionedBot: true,
    createTime: 1_000,
    ...overrides,
  };
}

function busyReplies(channel: FakeChannel): SentMessage[] {
  return channel.sent.filter((sent) =>
    "text" in sent.input
    && sent.input.text === "当前点歌请求较多，请稍后再试。");
}

function eventCount(logger: CapturingLogger, eventCode: string): number {
  return logger.records.filter(
    (record) => record.metadata?.eventCode === eventCode,
  ).length;
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail("timed out waiting for condition");
    await delay(5);
  }
}

test("supports 8-platform post unwrapping, quote-reply song requests, receive reactions, welcome/menu/reaction events, and interactive share card parsing", async () => {
  const channel = new FakeChannel();
  channel.quotedMessages.set("om_shared_1", "https://b23.tv/abc12345");
  const received: string[] = [];
  const menuEvents: string[] = [];
  const reactionEvents: string[] = [];
  const outboundTracked: Array<{ chatId: string; messageId: string; rawText: string }> = [];

  const bot = new FeishuBot({
    appId: "cli_ext",
    appSecret: "ext-secret",
    connectionStatePollMs: 60_000,
    reactOnReceive: true,
    channel,
    handler(text) {
      received.push(text);
      return `ok:${text}`;
    },
    welcomeHandler(event) {
      return {
        kind: "card",
        card: buildNoticeCard("欢迎", event.kind),
        fallbackText: event.kind,
      };
    },
    botMenuHandler(event) {
      menuEvents.push(event.eventKey);
      if (event.eventKey === "show_radio") {
        return {
          kind: "card",
          card: buildNoticeCard("实时电台", "live"),
          fallbackText: "live",
        };
      }
      return `menu:${event.eventKey}`;
    },
    onOutboundMessageSent(info) {
      outboundTracked.push({
        chatId: info.chatId,
        messageId: info.messageId,
        rawText: info.rawText,
      });
    },
    reactionHandler(event) {
      reactionEvents.push(`${event.messageId}:${event.emojiType}`);
      return `reacted:${event.emojiType}`;
    },
  });

  await bot.start();

  // 1. 8-platform post link unwrapping (Apple Music / Bilibili short link).
  channel.emitMessage(message(
    "m_post_bili",
    "听这首 [B站](https://b23.tv/xyz999) 和 [Apple](https://music.apple.com/cn/album/test/123?i=456)",
    { rawContentType: "post", mentionedBot: true },
  ));
  // 2. Quote-replying a colleague's shared song link with bare "@bot 点歌".
  channel.emitMessage(message(
    "m_quote_1",
    "点歌",
    { replyToMessageId: "om_shared_1", mentionedBot: true },
  ));
  // 3. Interactive share card carrying music URL.
  channel.emitMessage(message(
    "m_share_card",
    "https://music.163.com/song?id=186016",
    { rawContentType: "interactive", mentionedBot: true },
  ));
  await waitFor(() => received.length === 3);

  assert.equal(
    received[0],
    "听这首 https://b23.tv/xyz999 和 https://music.apple.com/cn/album/test/123?i=456",
  );
  assert.equal(received[1], "点歌 https://b23.tv/abc12345");
  assert.equal(received[2], "https://music.163.com/song?id=186016");
  assert.ok(channel.addedReactions.some((item) => item.messageId === "m_quote_1" && item.emojiType === "EYES"));

  // 4. Welcome event (deduplicated within 60s for same chat).
  channel.emitWelcome({ kind: "group_added", chatId: "oc_new_group" });
  channel.emitWelcome({ kind: "group_added", chatId: "oc_new_group" });
  await waitFor(() => channel.sent.some((item) => item.to === "oc_new_group"));
  assert.equal(channel.sent.filter((item) => item.to === "oc_new_group").length, 1);

  // 5. Bot menu click event (with chatId and P2P without chatId via sendToUser).
  channel.emitBotMenu({
    eventKey: "show_current",
    operatorId: "ou_u1",
    operatorName: "小林",
    chatId: "oc_menu_chat",
  });
  channel.emitBotMenu({
    eventKey: "show_radio",
    operatorId: "ou_u1",
    operatorName: "小林",
  });
  await waitFor(() =>
    menuEvents.length === 2
    && channel.sent.some((item) => item.to === "oc_menu_chat")
    && outboundTracked.some((item) => item.chatId === "ou_u1" && item.rawText === "show_radio"));
  assert.deepEqual(menuEvents, ["show_current", "show_radio"]);
  assert.ok(outboundTracked.some((item) => item.chatId === "ou_u1" && item.rawText === "show_radio"));

  // 6. Message reaction event.
  channel.emitReaction({
    messageId: "om_card_1",
    chatId: "oc_react_chat",
    emojiType: "NEXT",
    operatorId: "ou_u2",
    operatorName: "小王",
  });
  await waitFor(() => reactionEvents.length === 1 && channel.sent.some((item) => item.to === "oc_react_chat"));
  assert.deepEqual(reactionEvents, ["om_card_1:NEXT"]);

  // 7. Interactive raw share card body extraction helper.
  const extracted = extractTextFromRawFeishuMessageBody(
    "interactive",
    JSON.stringify({
      header: { title: { content: "分享单曲" } },
      elements: [{ tag: "a", href: "https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV" }],
    }),
  );
  assert.equal(extracted, "https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV");

  await bot.stop();
});
