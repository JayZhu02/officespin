import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import { TOPIC_ROBOT, type DWClientDownStream } from "dingtalk-stream";

import {
  DingTalkBot,
  type DingTalkBotLogger,
  type DingTalkLogMetadata,
  type DingTalkStreamClient,
} from "../src/dingtalk-bot.js";

class FakeStreamClient implements DingTalkStreamClient {
  connected = false;
  reconnecting = false;
  connectCalls = 0;
  disconnectCalls = 0;
  readonly acknowledgements: Array<{ messageId: string; result: unknown }> = [];
  private callback: ((event: DWClientDownStream) => void) | undefined;

  async connect(): Promise<void> {
    this.connectCalls += 1;
    this.connected = true;
  }

  disconnect(): void {
    this.disconnectCalls += 1;
    this.connected = false;
    this.reconnecting = false;
  }

  registerCallbackListener(
    topic: string,
    callback: (event: DWClientDownStream) => void,
  ): this {
    assert.equal(topic, TOPIC_ROBOT);
    this.callback = callback;
    return this;
  }

  socketCallBackResponse(messageId: string, result: unknown): void {
    this.acknowledgements.push({ messageId, result });
  }

  send(messageId: string, result: unknown): void {
    this.acknowledgements.push({ messageId, result });
  }

  emit(event: DWClientDownStream): void {
    assert.ok(this.callback, "robot callback must be registered during construction");
    this.callback(event);
  }
}

interface CapturedLog {
  level: "info" | "warn" | "error";
  message: string;
  metadata?: DingTalkLogMetadata;
}

class CapturingLogger implements DingTalkBotLogger {
  readonly records: CapturedLog[] = [];

  info(message: string, metadata?: DingTalkLogMetadata): void {
    this.records.push({ level: "info", message, metadata });
  }

  warn(message: string, metadata?: DingTalkLogMetadata): void {
    this.records.push({ level: "warn", message, metadata });
  }

  error(message: string, metadata?: DingTalkLogMetadata): void {
    this.records.push({ level: "error", message, metadata });
  }
}

test("ACKs immediately and processes accepted messages in strict arrival order", async () => {
  const client = new FakeStreamClient();
  const order: string[] = [];
  const replies: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const fetchImpl: typeof fetch = async (_input, init) => {
    replies.push(String(init?.body));
    return new Response('{"errcode":0}', { status: 200 });
  };
  const bot = new DingTalkBot({
    clientId: "test-client",
    clientSecret: "test-secret",
    client,
    connectionStatePollMs: 60_000,
    fetch: fetchImpl,
    async handler(text) {
      order.push(`start:${text}`);
      if (text === "one") await firstGate;
      order.push(`end:${text}`);
      return `reply:${text}`;
    },
  });

  await bot.start();
  client.emit(robotEvent("stream-1", "msg-1", "one"));
  client.emit(robotEvent("stream-2", "msg-2", "two"));

  assert.deepEqual(
    client.acknowledgements,
    [
      { messageId: "stream-1", result: { status: "SUCCESS", message: "OK" } },
      { messageId: "stream-2", result: { status: "SUCCESS", message: "OK" } },
    ],
  );
  assert.equal(bot.queuedMessageCount, 2);
  await waitFor(() => order.length === 1);
  assert.deepEqual(order, ["start:one"]);

  releaseFirst();
  await waitFor(() => bot.queuedMessageCount === 0);
  assert.deepEqual(order, ["start:one", "end:one", "start:two", "end:two"]);
  assert.equal(replies.length, 2);
  await bot.stop();
});

test("ACKs duplicate deliveries but invokes the command handler only once", async () => {
  const client = new FakeStreamClient();
  let handled = 0;
  const bot = new DingTalkBot({
    clientId: "test-client",
    clientSecret: "test-secret",
    client,
    connectionStatePollMs: 60_000,
    fetch: successfulFetch,
    handler() {
      handled += 1;
      return "ok";
    },
  });

  await bot.start();
  client.emit(robotEvent("stream-original", "same-msg", "first"));
  client.emit(robotEvent("stream-retry", "same-msg", "retry"));
  await waitFor(() => bot.queuedMessageCount === 0);

  assert.equal(client.acknowledgements.length, 2);
  assert.equal(handled, 1);
  await bot.stop();
});

test("uses an empty display name when DingTalk omits the sender nickname", async () => {
  const client = new FakeStreamClient();
  let receivedContext: { userId: string; userName: string } | undefined;
  const bot = new DingTalkBot({
    clientId: "test-client",
    clientSecret: "test-secret",
    client,
    connectionStatePollMs: 60_000,
    fetch: successfulFetch,
    handler(_text, context) {
      receivedContext = { userId: context.userId, userName: context.userName };
      return "ok";
    },
  });

  await bot.start();
  client.emit(robotEvent(
    "stream-no-nick",
    "msg-no-nick",
    "我的点歌",
    "conversation-1",
    "private-staff-id",
    "webhook-secret",
    null,
  ));
  await waitFor(() => bot.queuedMessageCount === 0);

  assert.deepEqual(receivedContext, {
    userId: "private-staff-id",
    userName: "",
  });
  await bot.stop();
});

test("observes five SDK reconnect cycles without starting a second reconnect loop", async () => {
  const client = new FakeStreamClient();
  const logger = new CapturingLogger();
  let handled = 0;
  const bot = new DingTalkBot({
    clientId: "test-client",
    clientSecret: "test-secret",
    client,
    logger,
    connectionStatePollMs: 60_000,
    fetch: successfulFetch,
    handler() {
      handled += 1;
      return "ok";
    },
  });

  await bot.start();
  assert.equal(bot.connected, true);
  assert.equal(bot.reconnecting, false);
  assert.equal(bot.connectionStatus, "connected");

  for (let cycle = 1; cycle <= 5; cycle += 1) {
    client.connected = false;
    client.reconnecting = true;
    assert.equal(bot.connectionStatus, "reconnecting");
    assert.equal(bot.connectionStatus, "reconnecting", "re-reading state must not duplicate logs");

    client.connected = true;
    client.reconnecting = false;
    assert.equal(bot.connectionStatus, "connected");
    assert.equal(bot.connectionStatus, "connected", "re-reading state must not duplicate logs");
  }

  assert.equal(client.connectCalls, 1, "only the SDK's initial connect is invoked by the bot");
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_INTERRUPTED"), 5);
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_RECONNECTING"), 5);
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_RECOVERED"), 5);

  client.emit(robotEvent("stream-after-recovery", "msg-after-recovery", "next"));
  await waitFor(() => bot.queuedMessageCount === 0);
  assert.equal(handled, 1, "message handling resumes after repeated recovery");
  assert.deepEqual(bot.connectionState, {
    connected: true,
    reconnecting: false,
    queuedMessages: 0,
    droppedMessages: 0,
    status: "connected",
  });

  await bot.stop();
  assert.equal(client.disconnectCalls, 1);
  assert.equal(bot.connectionStatus, "stopped");
});

test("normalizes a connected/reconnecting SDK conflict and logs once per episode", async () => {
  const client = new FakeStreamClient();
  const logger = new CapturingLogger();
  const bot = new DingTalkBot({
    clientId: "test-client",
    clientSecret: "test-secret",
    client,
    logger,
    connectionStatePollMs: 60_000,
    fetch: successfulFetch,
    handler: () => "ok",
  });

  await bot.start();
  client.connected = true;
  client.reconnecting = true;

  assert.equal(bot.connected, true);
  assert.equal(bot.reconnecting, false);
  assert.deepEqual(bot.connectionState, {
    connected: true,
    reconnecting: false,
    queuedMessages: 0,
    droppedMessages: 0,
    status: "connected",
  });
  assert.equal(bot.connectionStatus, "connected");
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_STATE_CONFLICT"), 1);
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_INTERRUPTED"), 0);
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_RECONNECTING"), 0);

  client.reconnecting = false;
  assert.equal(bot.connectionStatus, "connected", "a normal snapshot clears the conflict episode");
  client.reconnecting = true;
  assert.equal(bot.connectionStatus, "connected");
  assert.equal(
    eventCount(logger, "DINGTALK_CONNECTION_STATE_CONFLICT"),
    2,
    "a later conflict is logged after the prior conflict resolves",
  );

  const conflictLogs = logger.records.filter(
    (record) => record.metadata?.eventCode === "DINGTALK_CONNECTION_STATE_CONFLICT",
  );
  assert.ok(conflictLogs.every((record) => record.level === "warn"));
  assert.ok(conflictLogs.every((record) => record.metadata?.connected === true));
  assert.ok(conflictLogs.every((record) => record.metadata?.reconnecting === true));
  assert.ok(conflictLogs.every((record) => record.metadata?.effectiveReconnecting === false));

  await bot.stop();
});

test("recovers from a real reconnect when the SDK briefly reports both flags", async () => {
  const client = new FakeStreamClient();
  const logger = new CapturingLogger();
  const bot = new DingTalkBot({
    clientId: "test-client",
    clientSecret: "test-secret",
    client,
    logger,
    connectionStatePollMs: 60_000,
    fetch: successfulFetch,
    handler: () => "ok",
  });

  await bot.start();
  client.connected = false;
  client.reconnecting = true;
  assert.deepEqual(bot.connectionState, {
    connected: false,
    reconnecting: true,
    queuedMessages: 0,
    droppedMessages: 0,
    status: "reconnecting",
  });

  client.connected = true;
  assert.deepEqual(bot.connectionState, {
    connected: true,
    reconnecting: false,
    queuedMessages: 0,
    droppedMessages: 0,
    status: "connected",
  });
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_INTERRUPTED"), 1);
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_RECONNECTING"), 1);
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_RECOVERED"), 1);
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_STATE_CONFLICT"), 1);

  assert.equal(bot.connectionStatus, "connected");
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_RECOVERED"), 1);
  assert.equal(eventCount(logger, "DINGTALK_CONNECTION_STATE_CONFLICT"), 1);

  await bot.stop();
});

test("caps overload work, ACKs every callback, and rate-limits safe busy replies per group", async (context) => {
  const raw = {
    groupA: "private-overload-group-a",
    groupB: "private-overload-group-b",
    senderA: "private-overload-sender-a",
    senderB: "private-overload-sender-b",
    webhookA: "private-overload-webhook-a",
    webhookB: "private-overload-webhook-b",
  };
  const client = new FakeStreamClient();
  const logger = new CapturingLogger();
  const calls: Array<{ url: string; body: string }> = [];
  const handled: string[] = [];
  let now = 1_000;
  let activeHandlers = 0;
  let maxActiveHandlers = 0;
  let maxObservedQueue = 0;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), body: String(init?.body) });
    return new Response('{"errcode":0}', { status: 200 });
  };
  const bot = new DingTalkBot({
    clientId: "overload-client",
    clientSecret: "overload-secret",
    client,
    logger,
    connectionStatePollMs: 60_000,
    maxQueuedMessages: 1,
    busyReplyCooldownMs: 60_000,
    now: () => now,
    fetch: fetchImpl,
    async handler(text) {
      handled.push(text);
      activeHandlers += 1;
      maxActiveHandlers = Math.max(maxActiveHandlers, activeHandlers);
      try {
        if (text === "hold") await firstGate;
        return `reply:${text}`;
      } finally {
        activeHandlers -= 1;
      }
    },
  });
  let stopped = false;
  context.after(async () => {
    releaseFirst();
    if (!stopped) await bot.stop();
  });

  const emit = (
    streamMessageId: string,
    msgId: string,
    text: string,
    conversationId: string,
    senderId: string,
    webhookSecret: string,
  ): void => {
    client.emit(robotEvent(
      streamMessageId,
      msgId,
      text,
      conversationId,
      senderId,
      webhookSecret,
    ));
    maxObservedQueue = Math.max(maxObservedQueue, bot.queuedMessageCount);
    assert.ok(bot.queuedMessageCount <= 1, "the business backlog must stay capped");
  };
  const busyCalls = (): Array<{ url: string; body: string }> => calls.filter((call) => {
    const body = JSON.parse(call.body) as { text?: { content?: unknown } };
    return body.text?.content === "当前点歌请求较多，请稍后再试。";
  });

  await bot.start();
  emit("stream-hold", "msg-hold", "hold", raw.groupA, raw.senderA, raw.webhookA);
  await waitFor(() => handled.length === 1);

  emit("stream-drop-a1", "msg-drop-a1", "drop-a1", raw.groupA, raw.senderA, raw.webhookA);
  emit("stream-drop-a2", "msg-drop-a2", "drop-a2", raw.groupA, raw.senderA, raw.webhookA);
  emit("stream-drop-b1", "msg-drop-b1", "drop-b1", raw.groupB, raw.senderB, raw.webhookB);

  assert.equal(client.acknowledgements.length, 4, "overloaded callbacks are still ACKed");
  assert.deepEqual(handled, ["hold"], "dropped callbacks never enter the business chain");
  assert.equal(bot.connectionState.queuedMessages, 1);
  assert.equal(bot.connectionState.droppedMessages, 3);
  await waitFor(() => busyCalls().length === 2);
  assert.equal(
    busyCalls().filter((call) => call.url.includes(raw.webhookA)).length,
    1,
    "same-group overloads share one cooldown",
  );
  assert.equal(
    busyCalls().filter((call) => call.url.includes(raw.webhookB)).length,
    1,
    "a different group owns an independent cooldown",
  );

  now += 60_001;
  emit("stream-drop-a3", "msg-drop-a3", "drop-a3", raw.groupA, raw.senderA, raw.webhookA);
  await waitFor(() => busyCalls().length === 3);
  assert.equal(
    busyCalls().filter((call) => call.url.includes(raw.webhookA)).length,
    2,
    "the group may receive another busy reply after its cooldown",
  );
  assert.equal(bot.connectionState.droppedMessages, 4);

  releaseFirst();
  await waitFor(() => bot.queuedMessageCount === 0);
  emit(
    "stream-recovered",
    "msg-recovered",
    "recovered",
    raw.groupA,
    raw.senderA,
    raw.webhookA,
  );
  await waitFor(() => handled.length === 2 && bot.queuedMessageCount === 0);

  assert.equal(maxObservedQueue, 1);
  assert.equal(maxActiveHandlers, 1);
  assert.deepEqual(handled, ["hold", "recovered"], "capacity is reusable after the backlog drains");
  assert.deepEqual(
    client.acknowledgements.map(({ messageId }) => messageId),
    [
      "stream-hold",
      "stream-drop-a1",
      "stream-drop-a2",
      "stream-drop-b1",
      "stream-drop-a3",
      "stream-recovered",
    ],
  );
  assert.deepEqual(bot.connectionState, {
    connected: true,
    reconnecting: false,
    queuedMessages: 0,
    droppedMessages: 4,
    status: "connected",
  });
  assert.equal(eventCount(logger, "DINGTALK_MESSAGE_OVERLOAD"), 1);
  assert.equal(eventCount(logger, "DINGTALK_MESSAGE_OVERLOAD_SUMMARY"), 1);
  const overloadLog = logger.records.find(
    (record) => record.metadata?.eventCode === "DINGTALK_MESSAGE_OVERLOAD",
  );
  const overloadSummary = logger.records.find(
    (record) => record.metadata?.eventCode === "DINGTALK_MESSAGE_OVERLOAD_SUMMARY",
  );
  assert.match(String(overloadLog?.metadata?.streamMessageId), /^id_[a-f0-9]{16}$/);
  assert.match(String(overloadLog?.metadata?.conversationId), /^id_[a-f0-9]{16}$/);
  assert.equal(overloadSummary?.metadata?.droppedSinceLastLog, 3);

  const serializedLogs = JSON.stringify(logger.records);
  for (const identifier of [
    ...Object.values(raw),
    "stream-drop-a1",
    "msg-drop-a1",
  ]) {
    assert.equal(
      serializedLogs.includes(identifier),
      false,
      "overload logs must not expose raw DingTalk identifiers",
    );
  }

  await bot.stop();
  stopped = true;
});

test("caps concurrent busy replies across many overloaded groups", async (context) => {
  const client = new FakeStreamClient();
  let releaseHandler!: () => void;
  const handlerGate = new Promise<void>((resolve) => {
    releaseHandler = resolve;
  });
  let releaseBusyReplies!: () => void;
  const busyReplyGate = new Promise<void>((resolve) => {
    releaseBusyReplies = resolve;
  });
  let busyReplyCalls = 0;
  const fetchImpl: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { text?: { content?: unknown } };
    if (body.text?.content === "当前点歌请求较多，请稍后再试。") {
      busyReplyCalls += 1;
      await busyReplyGate;
    }
    return new Response('{"errcode":0}', { status: 200 });
  };
  const bot = new DingTalkBot({
    clientId: "busy-cap-client",
    clientSecret: "busy-cap-secret",
    client,
    connectionStatePollMs: 60_000,
    maxQueuedMessages: 1,
    maxBusyReplyTasks: 2,
    fetch: fetchImpl,
    async handler() {
      await handlerGate;
      return "ok";
    },
  });
  let stopped = false;
  context.after(async () => {
    releaseHandler();
    releaseBusyReplies();
    if (!stopped) await bot.stop();
  });

  await bot.start();
  client.emit(robotEvent("stream-hold-cap", "msg-hold-cap", "hold"));
  await waitFor(() => bot.queuedMessageCount === 1);
  for (let index = 0; index < 10; index += 1) {
    client.emit(robotEvent(
      `stream-drop-cap-${index}`,
      `msg-drop-cap-${index}`,
      "drop",
      `conversation-cap-${index}`,
      `sender-cap-${index}`,
      `webhook-cap-${index}`,
    ));
  }

  await waitFor(() => busyReplyCalls === 2);
  assert.equal(client.acknowledgements.length, 11);
  assert.equal(bot.connectionState.queuedMessages, 1);
  assert.equal(bot.connectionState.droppedMessages, 10);
  assert.equal(busyReplyCalls, 2, "busy reply concurrency must remain bounded");

  releaseBusyReplies();
  releaseHandler();
  await waitFor(() => bot.queuedMessageCount === 0);
  await bot.stop();
  stopped = true;
});

test("emits timestamped event codes and hashes every DingTalk identifier", async () => {
  const raw = {
    clientId: "client-id-raw",
    clientSecret: "client-secret-raw",
    streamMessageId: "stream-id-raw",
    msgId: "message-id-raw",
    conversationId: "conversation-id-raw",
    userId: "user-id-raw",
    webhookSecret: "webhook-secret-raw",
  };
  const client = new FakeStreamClient();
  const logger = new CapturingLogger();
  const bot = new DingTalkBot({
    clientId: raw.clientId,
    clientSecret: raw.clientSecret,
    client,
    logger,
    connectionStatePollMs: 60_000,
    fetch: successfulFetch,
    handler() {
      throw new Error(
        `${raw.userId} ${raw.msgId} ${raw.conversationId} `
        + `https://oapi.dingtalk.com/robot/sendBySession?session=${raw.webhookSecret} `
        + raw.clientSecret,
      );
    },
  });

  await bot.start();
  client.emit(robotEvent(
    raw.streamMessageId,
    raw.msgId,
    "play",
    raw.conversationId,
    raw.userId,
    raw.webhookSecret,
  ));
  await waitFor(() => bot.queuedMessageCount === 0);
  await bot.stop();

  const serialized = JSON.stringify(logger.records);
  for (const identifier of Object.values(raw)) {
    assert.equal(serialized.includes(identifier), false, `raw value leaked: ${identifier}`);
  }

  for (const record of logger.records) {
    assert.equal(typeof record.metadata?.eventCode, "string");
    assert.match(String(record.metadata?.timestamp), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  }

  const processing = logger.records.find(
    (record) => record.metadata?.eventCode === "DINGTALK_MESSAGE_PROCESSING",
  );
  const failed = logger.records.find(
    (record) => record.metadata?.eventCode === "DINGTALK_COMMAND_FAILED",
  );
  assert.match(String(processing?.metadata?.msgId), /^id_[a-f0-9]{16}$/);
  assert.equal(processing?.metadata?.msgId, failed?.metadata?.msgId);
  assert.match(String(processing?.metadata?.conversationId), /^id_[a-f0-9]{16}$/);
  assert.match(String(processing?.metadata?.userId), /^id_[a-f0-9]{16}$/);
  assert.match(String(failed?.metadata?.errorMessage), /id_[a-f0-9]{16}/);
  assert.doesNotMatch(String(failed?.metadata?.errorMessage), /https?:\/\//);
});

test("supports a client factory without exposing a second connection owner", async () => {
  const client = new FakeStreamClient();
  let receivedOptions: unknown;
  const bot = new DingTalkBot({
    clientId: "factory-client",
    clientSecret: "factory-secret",
    connectionStatePollMs: 60_000,
    fetch: successfulFetch,
    handler: () => "ok",
    clientFactory(options) {
      receivedOptions = options;
      return client;
    },
  });

  assert.deepEqual(receivedOptions, {
    clientId: "factory-client",
    clientSecret: "factory-secret",
    keepAlive: true,
    debug: false,
  });
  await bot.start();
  assert.equal(client.connectCalls, 1);
  await bot.stop();
});

const successfulFetch: typeof fetch = async () => new Response('{"errcode":0}', { status: 200 });

function robotEvent(
  streamMessageId: string,
  msgId: string,
  text: string,
  conversationId = "conversation-1",
  senderStaffId = "user-1",
  webhookSecret = "webhook-secret",
  senderNick: string | null = "Tester",
): DWClientDownStream {
  return {
    specVersion: "1.0",
    type: "CALLBACK",
    headers: {
      appId: "app-id",
      connectionId: "connection-id",
      contentType: "application/json",
      messageId: streamMessageId,
      time: new Date(0).toISOString(),
      topic: TOPIC_ROBOT,
    },
    data: JSON.stringify({
      msgtype: "text",
      msgId,
      conversationId,
      senderStaffId,
      ...(senderNick === null ? {} : { senderNick }),
      sessionWebhook: `https://oapi.dingtalk.com/robot/sendBySession?session=${webhookSecret}`,
      text: { content: text },
    }),
  };
}

function eventCount(logger: CapturingLogger, eventCode: string): number {
  return logger.records.filter((record) => record.metadata?.eventCode === eventCode).length;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail("timed out waiting for condition");
    await delay(5);
  }
}
