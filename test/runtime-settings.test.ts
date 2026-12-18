import assert from "node:assert/strict";
import test from "node:test";

import {
  createInheritedRuntimeSecretOverrides,
  createInheritedRuntimeSettingsOverrides,
  createRuntimeSettingsView,
  mergeRuntimeSecretOverrides,
  mergeRuntimeSettingsOverrides,
  resolveRuntimeSettings,
  RuntimeSettingsValidationError,
  runtimeSettingsEnvironmentFromProcessEnv,
} from "../src/runtime-settings.js";

test("reads the environment as a default layer and infers the existing DingTalk integration", () => {
  const environment = runtimeSettingsEnvironmentFromProcessEnv({
    DINGTALK_CLIENT_ID: "ding-client",
    DINGTALK_CLIENT_SECRET: "ding-secret",
    DINGTALK_ADMIN_USER_IDS: "alice, bob,alice",
    DINGTALK_MAX_QUEUED_MESSAGES: "250",
    DINGTALK_BUSY_REPLY_COOLDOWN_SECONDS: "45",
    FEISHU_REQUIRE_MENTION: "false",
    FEISHU_ALLOW_DIRECT_MESSAGES: "true",
    SPOTIFY_PROXY_URL: "http://127.0.0.1:7890",
    ALLOW_EXPLICIT: "yes",
    DUPLICATE_WINDOW_MINUTES: "0",
    SEARCH_RESULT_MINUTES: "20",
  });

  const view = createRuntimeSettingsView(
    0,
    createInheritedRuntimeSettingsOverrides(),
    createInheritedRuntimeSecretOverrides(),
    environment,
  );

  assert.deepEqual(view.activeChatPlatform, {
    value: "dingtalk",
    source: "environment",
    mode: "inherit",
  });
  assert.deepEqual(view.dingtalk.adminUserIds.value, ["alice", "bob"]);
  assert.equal(view.dingtalk.maxQueuedMessages.value, 250);
  assert.equal(view.dingtalk.busyReplyCooldownMs.value, 45_000);
  assert.deepEqual(view.dingtalk.clientSecret, {
    configured: true,
    source: "environment",
    mode: "inherit",
  });
  assert.equal(view.feishu.requireMention.value, false);
  assert.equal(view.policy.allowExplicit.value, true);
  assert.equal(view.policy.duplicateWindowMinutes.value, 0);
  assert.equal(view.spotify.proxyUrl.value, "http://127.0.0.1:7890/");
  assert.equal(JSON.stringify(view).includes("ding-secret"), false);
});

test("replace, clear, and inherit have distinct sources and deterministic values", () => {
  const environment = runtimeSettingsEnvironmentFromProcessEnv({
    ACTIVE_CHAT_PLATFORM: "dingtalk",
    DINGTALK_CLIENT_ID: "env-client",
    DINGTALK_CLIENT_SECRET: "env-secret",
    DINGTALK_MAX_QUEUED_MESSAGES: "300",
    SPOTIFY_DEVICE_NAME: "Environment speaker",
  });
  const settings = mergeRuntimeSettingsOverrides(
    createInheritedRuntimeSettingsOverrides(),
    {
      activeChatPlatform: { mode: "clear" },
      dingtalk: {
        clientId: { mode: "replace", value: "stored-client" },
        maxQueuedMessages: { mode: "clear" },
      },
      spotify: {
        deviceName: { mode: "clear" },
      },
    },
  );
  const secrets = mergeRuntimeSecretOverrides(
    createInheritedRuntimeSecretOverrides(),
    {
      dingtalk: {
        clientSecret: { mode: "clear" },
      },
      spotify: {
        clientSecret: { mode: "replace", value: "stored-spotify-secret" },
      },
    },
  );

  const view = createRuntimeSettingsView(4, settings, secrets, environment);
  const resolved = resolveRuntimeSettings(settings, secrets, environment);

  assert.deepEqual(view.activeChatPlatform, {
    value: null,
    source: "cleared",
    mode: "clear",
  });
  assert.deepEqual(view.dingtalk.clientId, {
    value: "stored-client",
    source: "stored",
    mode: "replace",
  });
  assert.deepEqual(view.dingtalk.maxQueuedMessages, {
    value: 100,
    source: "cleared",
    mode: "clear",
  });
  assert.deepEqual(view.dingtalk.clientSecret, {
    configured: false,
    source: "cleared",
    mode: "clear",
  });
  assert.deepEqual(view.spotify.clientSecret, {
    configured: true,
    source: "stored",
    mode: "replace",
  });
  assert.equal(resolved.dingtalk.clientSecret, null);
  assert.equal(resolved.spotify.clientSecret, "stored-spotify-secret");
  assert.equal(resolved.spotify.deviceName, null);
  assert.equal(JSON.stringify(view).includes("stored-spotify-secret"), false);
});

test("normalizes IDs and validates runtime bounds at the persistence boundary", () => {
  const merged = mergeRuntimeSettingsOverrides(
    createInheritedRuntimeSettingsOverrides(),
    {
      feishu: {
        adminUserIds: { mode: "replace", value: ["ou_a", " ou_b ", "ou_a"] },
        busyReplyCooldownMs: { mode: "replace", value: 1_000 },
      },
    },
  );
  assert.deepEqual(merged.feishu.adminUserIds, {
    mode: "replace",
    value: ["ou_a", "ou_b"],
  });

  assert.throws(
    () => mergeRuntimeSettingsOverrides(
      createInheritedRuntimeSettingsOverrides(),
      {
        dingtalk: {
          maxQueuedMessages: { mode: "replace", value: 0 },
        },
      },
    ),
    (error: unknown) =>
      error instanceof RuntimeSettingsValidationError
      && error.field === "dingtalk.maxQueuedMessages",
  );
  assert.throws(
    () => runtimeSettingsEnvironmentFromProcessEnv({ FEISHU_REQUIRE_MENTION: "sometimes" }),
    (error: unknown) =>
      error instanceof RuntimeSettingsValidationError
      && error.field === "FEISHU_REQUIRE_MENTION",
  );
  assert.throws(
    () => mergeRuntimeSettingsOverrides(
      createInheritedRuntimeSettingsOverrides(),
      {
        spotify: {
          proxyUrl: { mode: "replace", value: "file:///tmp/proxy" },
        },
      },
    ),
    RuntimeSettingsValidationError,
  );
  assert.throws(
    () => runtimeSettingsEnvironmentFromProcessEnv({
      SPOTIFY_PROXY_URL: "http://proxy-user:proxy-password@127.0.0.1:7890",
    }),
    (error: unknown) =>
      error instanceof RuntimeSettingsValidationError
      && error.field === "SPOTIFY_PROXY_URL",
  );
});

test("prefers Feishu when both Feishu and DingTalk credentials exist without ACTIVE_CHAT_PLATFORM", () => {
  const environment = runtimeSettingsEnvironmentFromProcessEnv({
    DINGTALK_CLIENT_ID: "ding-client",
    DINGTALK_CLIENT_SECRET: "ding-secret",
    FEISHU_APP_ID: "cli_feishu",
    FEISHU_APP_SECRET: "feishu-secret",
  });
  assert.equal(environment.activeChatPlatform, "feishu");
});
