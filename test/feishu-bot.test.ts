import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import type {
  NormalizedMessage,
  SendInput,
  SendOptions,
  SendResult,
  WSConnectionStatus,
} from "@larksuiteoapi/node-sdk";

import {
  FeishuBot,
  type FeishuBotLogger,
  type FeishuChannel,
  type FeishuLogMetadata,
} from "../src/feishu-bot.js";

type MessageHandler = (message: NormalizedMessage) => void | Promise<void>;
type ErrorHandler = (error: Error) => void;
type LifecycleHandler = () => void;

interface SentMessage {
  to: string;
  input: SendInput;
  options?: SendOptions;
}

class FakeChannel implements FeishuChannel {
  connectCalls = 0;
  disconnectCalls = 0;
  forceDisconnectCalls = 0;
  status: WSConnectionStatus | undefined = {
    state: "idle",
    reconnectAttempts: 0,
  };
  readonly sent: SentMessage[] = [];
  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly errorHandlers = new Set<ErrorHandler>();
  private readonly reconnectingHandlers = new Set<LifecycleHandler>();
  private readonly reconnectedHandlers = new Set<LifecycleHandler>();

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

  async send(
    to: string,
    input: SendInput,
    options?: SendOptions,
  ): Promise<SendResult> {
    this.sent.push({ to, input, options });
    return { messageId: `reply-${this.sent.length}` };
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
