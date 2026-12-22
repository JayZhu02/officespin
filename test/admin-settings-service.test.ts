import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  AdminSettingsService,
  type AdminEditableSettings,
} from "../src/admin-settings-service.js";
import {
  type ChatConnectionState,
  type ChatMessageHandler,
  type ChatPlatform,
  type ChatPlatformBot,
} from "../src/chat-platform.js";
import {
  ChatPlatformRuntime,
  type ChatPlatformRuntimeConfiguration,
} from "../src/chat-platform-runtime.js";
import {
  ADMIN_SECRETS_FILE_NAME,
  type SecretProtector,
} from "../src/dpapi-secret-store.js";
import {
  ADMIN_SETTINGS_FILE_NAME,
  SettingsRevisionConflictError,
  SettingsStore,
} from "../src/settings-store.js";
import type {
  RuntimeSettings,
  RuntimeSettingsEnvironment,
} from "../src/runtime-settings.js";

class Base64Protector implements SecretProtector {
  async protect(plaintext: string): Promise<string> {
    return Buffer.from(plaintext, "utf8").toString("base64");
  }

  async unprotect(protectedValue: string): Promise<string> {
    return Buffer.from(protectedValue, "base64").toString("utf8");
  }
}

test("GET exposes only secret descriptors and never returns environment or stored secret values", async (t) => {
  const environment: RuntimeSettingsEnvironment = {
    activeChatPlatform: "dingtalk",
    dingtalk: {
      clientId: "ding-client",
      clientSecret: "environment-dingtalk-secret",
    },
    spotify: {
      clientId: "spotify-client",
      clientSecret: "environment-spotify-secret",
    },
  };
  const harness = await createHarness(t, environment);
  await harness.settingsStore.update({
    expectedRevision: 0,
    secrets: {
      feishu: {
        appSecret: { mode: "replace", value: "stored-feishu-secret" },
      },
    },
  });

  const response = await harness.service.getSettings();
  const serialized = JSON.stringify(response);

  assert.equal(serialized.includes("environment-dingtalk-secret"), false);
  assert.equal(serialized.includes("environment-spotify-secret"), false);
  assert.equal(serialized.includes("stored-feishu-secret"), false);
  assert.deepEqual(response.secrets, {
    "dingtalk.clientSecret": {
      configured: true,
      source: "environment",
      environmentConfigured: true,
    },
    "feishu.appSecret": {
      configured: true,
      source: "web",
      environmentConfigured: false,
    },
    "wecom.secret": {
      configured: false,
      source: "unset",
      environmentConfigured: false,
    },
    "spotify.clientSecret": {
      configured: true,
      source: "environment",
      environmentConfigured: true,
    },
  });
  for (const descriptor of Object.values(response.secrets)) {
    assert.deepEqual(
      Object.keys(descriptor ?? {}).sort(),
      ["configured", "environmentConfigured", "source"],
    );
  }
});

test("a complete PUT persists every editable field, increments revision, and applies resolved settings", async (t) => {
  const applied: RuntimeSettings[] = [];
  const harness = await createHarness(t, {}, async (settings) => {
    applied.push(settings);
  });
  const settings = editableSettings({
    activeChatPlatform: "feishu",
    feishu: {
      appId: "cli_feishu",
      requireMention: false,
      allowDirectMessages: true,
      adminOpenIds: ["ou_admin_a", "ou_admin_b"],
      replyInThread: true,
      announceNowPlaying: true,
      announceMentionRequester: true,
      reactOnReceive: false,
    },
    dingtalk: {
      clientId: "ding-app-key",
      adminIds: ["staff-a"],
      queueLimit: 321,
      busyCooldownSeconds: 17,
    },
    wecom: {
      botId: "aib_wecom",
      allowDirectMessages: false,
      adminUserIds: ["wecom-admin-1"],
    },
    spotify: {
      clientId: "spotify-web-client",
      deviceName: "Office speaker",
      proxyUrl: "http://127.0.0.1:7890",
    },
    requestPolicy: {
      allowExplicit: true,
      deduplicateWindowMinutes: 45,
      searchSessionMinutes: 12,
      skipCooldownSeconds: 20,
      skipVoteThreshold: 3,
    },
  });

  const response = await harness.service.updateSettings({
    revision: 0,
    settings,
    secrets: {
      "dingtalk.clientSecret": { mode: "replace", value: "ding-web-secret" },
      "feishu.appSecret": { mode: "replace", value: "feishu-web-secret" },
      "wecom.secret": { mode: "replace", value: "wecom-web-secret" },
      "spotify.clientSecret": { mode: "replace", value: "spotify-web-secret" },
    },
  });

  assert.equal(response.revision, 1);
  assert.deepEqual(response.settings, {
    ...settings,
    spotify: {
      ...settings.spotify,
      proxyUrl: "http://127.0.0.1:7890/",
    },
  });
  assert.equal(applied.length, 1);
  assert.equal(applied[0]?.activeChatPlatform, "feishu");
  assert.equal(applied[0]?.dingtalk.clientSecret, "ding-web-secret");
  assert.equal(applied[0]?.feishu.appSecret, "feishu-web-secret");
  assert.equal(applied[0]?.wecom.secret, "wecom-web-secret");
  assert.equal(applied[0]?.wecom.botId, "aib_wecom");
  assert.deepEqual(applied[0]?.wecom.adminUserIds, ["wecom-admin-1"]);
  assert.equal(applied[0]?.spotify.clientSecret, "spotify-web-secret");
  assert.equal(applied[0]?.dingtalk.busyReplyCooldownMs, 17_000);
  assert.deepEqual(applied[0]?.feishu.adminUserIds, ["ou_admin_a", "ou_admin_b"]);
  assert.equal(applied[0]?.feishu.replyInThread, true);
  assert.equal(applied[0]?.feishu.announceNowPlaying, true);
  assert.equal(applied[0]?.feishu.announceMentionRequester, true);
  assert.equal(applied[0]?.feishu.reactOnReceive, false);
  assert.deepEqual(applied[0]?.policy, {
    allowExplicit: true,
    duplicateWindowMinutes: 45,
    searchResultMinutes: 12,
    skipCooldownSeconds: 20,
    skipVoteThreshold: 3,
  });

  const reloaded = new SettingsStore(harness.directory, {
    environment: {},
    secretProtector: new Base64Protector(),
  });
  await reloaded.initialize();
  const persisted = await reloaded.resolveForRuntime();
  assert.deepEqual(persisted, applied[0]);
  assert.equal(
    (await readFile(path.join(harness.directory, ADMIN_SETTINGS_FILE_NAME), "utf8"))
      .includes("feishu-web-secret"),
    false,
  );
  assert.equal(
    (await readFile(path.join(harness.directory, ADMIN_SECRETS_FILE_NAME), "utf8"))
      .includes("feishu-web-secret"),
    false,
  );
});

test("a stale PUT revision is rejected and never calls the apply callback", async (t) => {
  const applied: RuntimeSettings[] = [];
  const harness = await createHarness(t, {}, (settings) => {
    applied.push(settings);
  });
  const firstSettings = editableSettings({
    requestPolicy: {
      allowExplicit: false,
      deduplicateWindowMinutes: 90,
      searchSessionMinutes: 8,
    },
  });
  await harness.service.updateSettings({
    revision: 0,
    settings: firstSettings,
    secrets: {},
  });

  await assert.rejects(
    harness.service.updateSettings({
      revision: 0,
      settings: editableSettings({
        requestPolicy: {
          allowExplicit: true,
          deduplicateWindowMinutes: 5,
          searchSessionMinutes: 5,
        },
      }),
      secrets: {},
    }),
    (error: unknown) =>
      error instanceof SettingsRevisionConflictError
      && error.expectedRevision === 0
      && error.actualRevision === 1,
  );

  assert.equal(applied.length, 1);
  const view = await harness.settingsStore.getView();
  assert.equal(view.revision, 1);
  assert.equal(view.policy.duplicateWindowMinutes.value, 90);
});

test("reports a saved revision when hot application fails instead of stranding the client", async (t) => {
  const harness = await createHarness(t, {}, () => {
    throw new Error("runtime refused the update");
  });

  const response = await harness.service.updateSettings({
    revision: 0,
    settings: editableSettings({
      requestPolicy: {
        allowExplicit: true,
        deduplicateWindowMinutes: 30,
        searchSessionMinutes: 5,
      },
    }),
    secrets: {},
  });

  assert.equal(response.revision, 1);
  assert.deepEqual(response.runtimeApplication, {
    status: "restart_required",
    message: "设置已经安全保存，但部分运行配置未能即时应用；请重启服务后生效。",
  });
  assert.equal((await harness.settingsStore.getView()).revision, 1);
});

test("serializes persistence and hot application as one ordered operation", async (t) => {
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const appliedWindows: number[] = [];
  const harness = await createHarness(t, {}, async (settings) => {
    appliedWindows.push(settings.policy.duplicateWindowMinutes);
    if (settings.policy.duplicateWindowMinutes === 30) await firstGate;
  });

  const first = harness.service.updateSettings({
    revision: 0,
    settings: editableSettings({
      requestPolicy: {
        allowExplicit: false,
        deduplicateWindowMinutes: 30,
        searchSessionMinutes: 5,
      },
    }),
    secrets: {},
  });
  while (appliedWindows.length === 0) await new Promise((resolve) => setImmediate(resolve));

  const second = harness.service.updateSettings({
    revision: 1,
    settings: editableSettings({
      requestPolicy: {
        allowExplicit: false,
        deduplicateWindowMinutes: 60,
        searchSessionMinutes: 5,
      },
    }),
    secrets: {},
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await harness.settingsStore.getView()).revision, 1);

  releaseFirst();
  const [, secondResponse] = await Promise.all([first, second]);
  assert.equal(secondResponse.revision, 2);
  assert.deepEqual(appliedWindows, [30, 60]);
});

test("platform test uses the temporary form candidate without persisting or applying it", async (t) => {
  const applied: RuntimeSettings[] = [];
  const harness = await createHarness(
    t,
    {
      activeChatPlatform: "dingtalk",
      dingtalk: {
        clientId: "current-ding-client",
        clientSecret: "current-ding-secret",
      },
      feishu: {
        appId: "current-feishu-app",
        appSecret: "current-feishu-secret",
      },
    },
    (settings) => {
      applied.push(settings);
    },
  );
  const beforeView = await harness.settingsStore.getView();
  const beforeRuntime = await harness.settingsStore.resolveForRuntime();
  const candidate = editableSettings({
    activeChatPlatform: "feishu",
    feishu: {
      appId: "candidate-feishu-app",
      requireMention: false,
      allowDirectMessages: false,
      adminOpenIds: ["candidate-admin"],
    },
  });

  const result = await harness.service.testChatPlatform("feishu", {
    settings: candidate,
    secrets: {
      "feishu.appSecret": {
        mode: "replace",
        value: "candidate-feishu-secret",
      },
    },
  });

  assert.equal(result.ok, true);
  assert.equal(harness.createdBots.length, 1);
  assert.equal(harness.createdBots[0]?.platform, "feishu");
  assert.equal(harness.createdBots[0]?.starts, 1);
  assert.equal(harness.createdBots[0]?.stops, 1);
  const testedConfiguration = harness.createdBots[0]?.configuration;
  assert.equal(testedConfiguration?.activeChatPlatform, "feishu");
  assert.equal(testedConfiguration?.feishu.appId, "candidate-feishu-app");
  assert.equal(testedConfiguration?.feishu.appSecret, "candidate-feishu-secret");
  assert.equal(testedConfiguration?.feishu.requireMention, false);
  assert.equal(testedConfiguration?.feishu.allowDirectMessages, false);

  assert.deepEqual(await harness.settingsStore.getView(), beforeView);
  assert.deepEqual(await harness.settingsStore.resolveForRuntime(), beforeRuntime);
  assert.equal(applied.length, 0);
  assert.deepEqual(await readdir(harness.directory), []);
});

interface Harness {
  directory: string;
  settingsStore: SettingsStore;
  service: AdminSettingsService;
  createdBots: FakeBot[];
}

async function createHarness(
  t: test.TestContext,
  environment: RuntimeSettingsEnvironment,
  applyRuntimeSettings: (settings: RuntimeSettings) => void | Promise<void> = () => undefined,
): Promise<Harness> {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-admin-settings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const settingsStore = new SettingsStore(directory, {
    environment,
    secretProtector: new Base64Protector(),
  });
  await settingsStore.initialize();

  const createdBots: FakeBot[] = [];
  const chatRuntime = new ChatPlatformRuntime({
    handler: async () => "",
    botFactory(platform, configuration, handler) {
      const bot = new FakeBot(platform, configuration, handler);
      createdBots.push(bot);
      return bot;
    },
  });
  const service = new AdminSettingsService({
    settingsStore,
    chatRuntime,
    environment,
    applyRuntimeSettings,
    isSpotifyAuthorized: () => true,
    bootstrap: {
      host: "127.0.0.1",
      port: 3000,
      dataDir: directory,
      logDir: path.join(directory, "logs"),
    },
    runtime: {
      appVersion: "test",
      startedAt: "2026-07-23T00:00:00.000Z",
      environment: "test",
    },
    now: () => Date.parse("2026-07-23T00:01:00.000Z"),
  });
  return { directory, settingsStore, service, createdBots };
}

class FakeBot implements ChatPlatformBot {
  isRunning = false;
  starts = 0;
  stops = 0;
  private state: ChatConnectionState = {
    connected: false,
    reconnecting: false,
    queuedMessages: 0,
    droppedMessages: 0,
    status: "stopped",
  };

  constructor(
    readonly platform: ChatPlatform,
    readonly configuration: ChatPlatformRuntimeConfiguration,
    readonly handler: ChatMessageHandler,
  ) {}

  get connectionState(): ChatConnectionState {
    return { ...this.state };
  }

  async start(): Promise<void> {
    this.starts += 1;
    this.isRunning = true;
    this.state = {
      ...this.state,
      connected: true,
      status: "connected",
    };
  }

  async stop(): Promise<void> {
    this.stops += 1;
    this.isRunning = false;
    this.state = {
      ...this.state,
      connected: false,
      status: "stopped",
    };
  }
}

function editableSettings(
  overrides: Partial<AdminEditableSettings> = {},
): AdminEditableSettings {
  return {
    activeChatPlatform: overrides.activeChatPlatform ?? "dingtalk",
    feishu: overrides.feishu ?? {
      appId: "",
      requireMention: true,
      allowDirectMessages: true,
      adminOpenIds: [],
      replyInThread: false,
      announceNowPlaying: false,
      announceMentionRequester: false,
      reactOnReceive: true,
    },
    dingtalk: overrides.dingtalk ?? {
      clientId: "",
      adminIds: [],
      queueLimit: 100,
      busyCooldownSeconds: 60,
    },
    wecom: overrides.wecom ?? {
      botId: "",
      allowDirectMessages: true,
      adminUserIds: [],
    },
    spotify: overrides.spotify ?? {
      clientId: "",
      deviceName: "",
      proxyUrl: "",
    },
    requestPolicy: overrides.requestPolicy ?? {
      allowExplicit: false,
      deduplicateWindowMinutes: 180,
      searchSessionMinutes: 10,
      skipCooldownSeconds: 0,
      skipVoteThreshold: 1,
    },
  };
}
