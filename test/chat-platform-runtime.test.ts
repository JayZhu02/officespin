import assert from "node:assert/strict";
import test from "node:test";

import type {
  ChatConnectionState,
  ChatPlatform,
  ChatPlatformBot,
} from "../src/chat-platform.js";
import {
  ChatPlatformRuntime,
  type ChatPlatformRuntimeConfiguration,
} from "../src/chat-platform-runtime.js";

class FakeBot implements ChatPlatformBot {
  isRunning = false;
  failStart = false;
  statusOverride?: ChatConnectionState["status"];
  startCalls = 0;
  stopCalls = 0;

  constructor(readonly platform: ChatPlatform) {}

  get connectionState(): ChatConnectionState {
    const status = this.statusOverride ?? (this.isRunning ? "connected" : "stopped");
    return {
      connected: status === "connected",
      reconnecting: status === "reconnecting",
      queuedMessages: 0,
      droppedMessages: 0,
      status,
    };
  }

  async start(): Promise<void> {
    this.startCalls += 1;
    if (this.failStart) throw new Error("bad credentials");
    this.isRunning = true;
  }

  async stop(): Promise<void> {
    this.stopCalls += 1;
    this.isRunning = false;
  }
}

function configuration(activeChatPlatform: ChatPlatform = "dingtalk"): ChatPlatformRuntimeConfiguration {
  return {
    activeChatPlatform,
    dingtalk: {
      clientId: "ding-id",
      clientSecret: "ding-secret",
      maxQueuedMessages: 100,
      busyReplyCooldownMs: 60_000,
    },
    feishu: {
      appId: "feishu-id",
      appSecret: "feishu-secret",
      maxQueuedMessages: 100,
      busyReplyCooldownMs: 60_000,
      requireMention: true,
      allowDirectMessages: true,
    },
  };
}

test("connects the candidate before stopping the previous platform", async () => {
  const events: string[] = [];
  const bots: FakeBot[] = [];
  const runtime = new ChatPlatformRuntime({
    handler: () => "ok",
    botFactory(platform) {
      const bot = new FakeBot(platform);
      bot.start = async () => {
        events.push(`start:${platform}`);
        bot.isRunning = true;
      };
      bot.stop = async () => {
        events.push(`stop:${platform}`);
        bot.isRunning = false;
      };
      bots.push(bot);
      return bot;
    },
  });

  await runtime.activate("dingtalk", configuration());
  await runtime.activate("feishu", configuration("feishu"));

  assert.deepEqual(events, ["start:dingtalk", "start:feishu", "stop:dingtalk"]);
  assert.equal(runtime.activePlatform, "feishu");
  assert.equal(bots[0]?.isRunning, false);
  assert.equal(bots[1]?.isRunning, true);
});

test("keeps the live platform when the candidate cannot connect", async () => {
  const dingTalk = new FakeBot("dingtalk");
  const feishu = new FakeBot("feishu");
  feishu.failStart = true;
  const runtime = new ChatPlatformRuntime({
    handler: () => "ok",
    botFactory: (platform) => platform === "dingtalk" ? dingTalk : feishu,
  });

  await runtime.activate("dingtalk", configuration());
  await assert.rejects(
    runtime.activate("feishu", configuration("feishu")),
    /bad credentials/,
  );

  assert.equal(runtime.activePlatform, "dingtalk");
  assert.equal(dingTalk.isRunning, true);
  assert.equal(dingTalk.stopCalls, 0);
});

test("recreates a same-configuration platform after its SDK is permanently disconnected", async () => {
  const bots: FakeBot[] = [];
  const runtime = new ChatPlatformRuntime({
    handler: () => "ok",
    botFactory(platform) {
      const bot = new FakeBot(platform);
      bots.push(bot);
      return bot;
    },
  });

  await runtime.activate("feishu", configuration("feishu"));
  bots[0]!.statusOverride = "disconnected";
  await runtime.activate("feishu", configuration("feishu"));

  assert.equal(bots.length, 2);
  assert.equal(bots[0]?.stopCalls, 1);
  assert.equal(bots[1]?.isRunning, true);
  assert.equal(runtime.activePlatform, "feishu");
});

test("reports configured inactive platforms without creating connections", () => {
  const runtime = new ChatPlatformRuntime({
    handler: () => "ok",
    botFactory: (platform) => new FakeBot(platform),
  });

  assert.deepEqual(
    runtime.getPlatformStates(configuration()).map(({ platform, configured, active, status }) => ({
      platform,
      configured,
      active,
      status,
    })),
    [
      { platform: "dingtalk", configured: true, active: false, status: "stopped" },
      { platform: "feishu", configured: true, active: false, status: "stopped" },
      { platform: "wecom", configured: false, active: false, status: "stopped" },
    ],
  );
});

test("supports optional Feishu rich message and card action handlers in ChatPlatformRuntimeOptions", () => {
  const runtime = new ChatPlatformRuntime({
    handler: () => "plain",
    feishuMessageHandler: () => ({ kind: "text", text: "rich" }),
    feishuCardActionHandler: () => ({ toast: { type: "success", content: "ok" } }),
    botFactory: (platform) => new FakeBot(platform),
  });
  assert.equal(runtime.activePlatform, null);
});
