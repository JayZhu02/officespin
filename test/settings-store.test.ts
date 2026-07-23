import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ADMIN_SECRETS_FILE_NAME,
  WindowsDpapiSecretProtector,
  type SecretProtector,
} from "../src/dpapi-secret-store.js";
import {
  ADMIN_SETTINGS_FILE_NAME,
  SettingsRevisionConflictError,
  SettingsStore,
  SettingsStoreError,
} from "../src/settings-store.js";

class Base64Protector implements SecretProtector {
  async protect(plaintext: string): Promise<string> {
    return Buffer.from(plaintext, "utf8").toString("base64");
  }

  async unprotect(protectedValue: string): Promise<string> {
    return Buffer.from(protectedValue, "base64").toString("utf8");
  }
}

test("persists non-secret overrides without invoking DPAPI on a non-Windows platform", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-settings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const options = {
    environment: {
      activeChatPlatform: "dingtalk" as const,
      dingtalk: {
        clientId: "environment-client",
        clientSecret: "environment-secret",
        maxQueuedMessages: 200,
      },
      policy: {
        allowExplicit: false,
      },
    },
    secretProtector: new WindowsDpapiSecretProtector({ platform: "linux" }),
  };
  const store = new SettingsStore(directory, options);

  const initial = await store.initialize();
  assert.equal(initial.revision, 0);
  assert.equal(initial.dingtalk.clientId.source, "environment");
  assert.equal(initial.dingtalk.clientSecret.configured, true);

  const updated = await store.update({
    expectedRevision: 0,
    settings: {
      dingtalk: {
        clientId: { mode: "replace", value: "web-client" },
        maxQueuedMessages: { mode: "clear" },
      },
      policy: {
        allowExplicit: { mode: "replace", value: true },
      },
    },
  });
  assert.equal(updated.revision, 1);
  assert.deepEqual(updated.dingtalk.clientId, {
    value: "web-client",
    source: "stored",
    mode: "replace",
  });
  assert.equal(updated.dingtalk.maxQueuedMessages.value, 100);
  assert.equal(updated.dingtalk.maxQueuedMessages.source, "cleared");
  assert.equal(updated.policy.allowExplicit.value, true);

  const raw = JSON.parse(
    await readFile(path.join(directory, ADMIN_SETTINGS_FILE_NAME), "utf8"),
  ) as Record<string, unknown>;
  assert.equal(raw.schemaVersion, 1);
  assert.equal(raw.revision, 1);
  assert.equal(await fileExists(path.join(directory, ADMIN_SECRETS_FILE_NAME)), false);

  const reloaded = new SettingsStore(directory, options);
  const reloadedView = await reloaded.initialize();
  assert.deepEqual(reloadedView, updated);
  const runtime = await reloaded.resolveForRuntime();
  assert.equal(runtime.dingtalk.clientId, "web-client");
  assert.equal(runtime.dingtalk.clientSecret, "environment-secret");
  assert.equal(runtime.policy.allowExplicit, true);
});

test("stores write-only secrets separately and never exposes their values in the API view", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-settings-secret-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const secret = "feishu-secret-sentinel";
  const options = {
    environment: {
      feishu: {
        appId: "cli_a",
      },
    },
    secretProtector: new Base64Protector(),
  };
  const store = new SettingsStore(directory, options);
  await store.initialize();

  const view = await store.update({
    expectedRevision: 0,
    settings: {
      activeChatPlatform: { mode: "replace", value: "feishu" },
    },
    secrets: {
      feishu: {
        appSecret: { mode: "replace", value: secret },
      },
    },
  });

  assert.deepEqual(view.feishu.appSecret, {
    configured: true,
    source: "stored",
    mode: "replace",
  });
  assert.equal(JSON.stringify(view).includes(secret), false);
  assert.equal((await readFile(path.join(directory, ADMIN_SETTINGS_FILE_NAME), "utf8")).includes(secret), false);
  assert.equal((await readFile(path.join(directory, ADMIN_SECRETS_FILE_NAME), "utf8")).includes(secret), false);

  const runtime = await store.resolveForRuntime();
  assert.equal(runtime.feishu.appSecret, secret);
  const reloaded = new SettingsStore(directory, options);
  assert.deepEqual(await reloaded.initialize(), view);
  assert.equal((await reloaded.resolveForRuntime()).feishu.appSecret, secret);
  assert.deepEqual((await readdir(directory)).sort(), [
    ADMIN_SECRETS_FILE_NAME,
    ADMIN_SETTINGS_FILE_NAME,
  ]);
});

test("secret inherit, replace, and clear preserve environment precedence explicitly", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-settings-secret-modes-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new SettingsStore(directory, {
    environment: {
      spotify: {
        clientSecret: "environment-spotify-secret",
      },
    },
    secretProtector: new Base64Protector(),
  });
  await store.initialize();

  const replaced = await store.update({
    expectedRevision: 0,
    secrets: {
      spotify: {
        clientSecret: { mode: "replace", value: "stored-spotify-secret" },
      },
    },
  });
  assert.deepEqual(replaced.spotify.clientSecret, {
    configured: true,
    source: "stored",
    mode: "replace",
  });

  const inherited = await store.update({
    expectedRevision: 1,
    secrets: {
      spotify: {
        clientSecret: { mode: "inherit" },
      },
    },
  });
  assert.deepEqual(inherited.spotify.clientSecret, {
    configured: true,
    source: "environment",
    mode: "inherit",
  });
  assert.equal((await store.resolveForRuntime()).spotify.clientSecret, "environment-spotify-secret");

  const cleared = await store.update({
    expectedRevision: 2,
    secrets: {
      spotify: {
        clientSecret: { mode: "clear" },
      },
    },
  });
  assert.deepEqual(cleared.spotify.clientSecret, {
    configured: false,
    source: "cleared",
    mode: "clear",
  });
  assert.equal((await store.resolveForRuntime()).spotify.clientSecret, null);
});

test("serializes concurrent writes and rejects stale revisions without losing the winner", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-settings-revision-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new SettingsStore(directory, {
    environment: {},
    secretProtector: new Base64Protector(),
  });
  await store.initialize();

  const first = store.update({
    expectedRevision: 0,
    settings: {
      policy: {
        searchResultMinutes: { mode: "replace", value: 15 },
      },
    },
  });
  const stale = store.update({
    expectedRevision: 0,
    settings: {
      policy: {
        searchResultMinutes: { mode: "replace", value: 20 },
      },
    },
  });

  assert.equal((await first).revision, 1);
  await assert.rejects(
    stale,
    (error: unknown) =>
      error instanceof SettingsRevisionConflictError
      && error.expectedRevision === 0
      && error.actualRevision === 1,
  );
  const view = await store.getView();
  assert.equal(view.policy.searchResultMinutes.value, 15);
  assert.equal(view.revision, 1);
});

test("rejects malformed persisted settings with a stable, non-sensitive error", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-settings-invalid-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    path.join(directory, ADMIN_SETTINGS_FILE_NAME),
    JSON.stringify({
      schemaVersion: 1,
      revision: 3,
      settings: {
        unexpected: "provider-secret-sentinel",
      },
    }),
    "utf8",
  );
  const store = new SettingsStore(directory, {
    environment: {},
    secretProtector: new Base64Protector(),
  });

  await assert.rejects(
    store.initialize(),
    (error: unknown) =>
      error instanceof SettingsStoreError
      && error.code === "SETTINGS_INVALID"
      && !`${error.message} ${String(error.cause)}`.includes("provider-secret-sentinel"),
  );
});

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await readFile(filePath);
    return true;
  } catch (error) {
    if (
      error instanceof Error
      && "code" in error
      && (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
}
