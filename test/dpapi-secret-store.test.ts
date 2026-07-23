import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ADMIN_SECRETS_FILE_NAME,
  DpapiSecretStore,
  SecretProtectionError,
  SecretStoreError,
  WindowsDpapiSecretProtector,
  type DpapiCommandRunner,
  type SecretProtector,
} from "../src/dpapi-secret-store.js";
import {
  createInheritedRuntimeSecretOverrides,
  mergeRuntimeSecretOverrides,
} from "../src/runtime-settings.js";

class Base64Protector implements SecretProtector {
  protectCalls = 0;
  unprotectCalls = 0;

  async protect(plaintext: string): Promise<string> {
    this.protectCalls += 1;
    return Buffer.from(plaintext, "utf8").toString("base64");
  }

  async unprotect(protectedValue: string): Promise<string> {
    this.unprotectCalls += 1;
    return Buffer.from(protectedValue, "base64").toString("utf8");
  }
}

test("passes secret material through stdin and never places it in PowerShell arguments", async () => {
  const calls: Array<{ executable: string; args: readonly string[]; stdin: string }> = [];
  const runner: DpapiCommandRunner = {
    async run(executable, args, stdin) {
      calls.push({ executable, args, stdin });
      return {
        exitCode: 0,
        stdout: calls.length === 1 ? "protected-result\n" : "restored-secret",
        stderr: "",
      };
    },
  };
  const protector = new WindowsDpapiSecretProtector({
    platform: "win32",
    powershellExecutable: "powershell-test.exe",
    runner,
  });

  assert.equal(await protector.protect("plain-secret-sentinel"), "protected-result");
  assert.equal(await protector.unprotect("protected-result"), "restored-secret");

  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.executable, "powershell-test.exe");
  assert.equal(calls[0]?.stdin, "plain-secret-sentinel");
  assert.equal(calls[1]?.stdin, "protected-result");
  for (const call of calls) {
    const commandLine = [call.executable, ...call.args].join(" ");
    assert.equal(commandLine.includes("plain-secret-sentinel"), false);
    assert.equal(commandLine.includes("protected-result"), false);
    assert.ok(call.args.includes("-EncodedCommand"));
  }
});

test("reports DPAPI as unavailable on non-Windows platforms before starting a process", async () => {
  let runs = 0;
  const protector = new WindowsDpapiSecretProtector({
    platform: "linux",
    runner: {
      async run() {
        runs += 1;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
  });

  await assert.rejects(
    protector.protect("must-not-leak"),
    (error: unknown) =>
      error instanceof SecretProtectionError
      && error.code === "DPAPI_UNAVAILABLE"
      && !error.message.includes("must-not-leak"),
  );
  assert.equal(runs, 0);
});

test("persists only a protected envelope and round-trips all secret override modes", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-secrets-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const protector = new Base64Protector();
  const store = new DpapiSecretStore(directory, { protector });
  const overrides = mergeRuntimeSecretOverrides(
    createInheritedRuntimeSecretOverrides(),
    {
      dingtalk: {
        clientSecret: { mode: "replace", value: "ding-secret-sentinel" },
      },
      feishu: {
        appSecret: { mode: "clear" },
      },
    },
  );

  await store.save(overrides);
  const raw = await readFile(path.join(directory, ADMIN_SECRETS_FILE_NAME), "utf8");
  assert.equal(raw.includes("ding-secret-sentinel"), false);
  assert.equal(raw.includes('"clientSecret"'), false);
  assert.equal(protector.protectCalls, 1);

  assert.deepEqual(await store.load(), overrides);
  assert.equal(protector.unprotectCalls, 1);
  const files = await import("node:fs/promises").then(({ readdir }) => readdir(directory));
  assert.deepEqual(files, [ADMIN_SECRETS_FILE_NAME]);
});

test("a missing secret file does not invoke DPAPI, allowing non-secret use cross-platform", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-secrets-missing-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new DpapiSecretStore(directory, {
    protector: new WindowsDpapiSecretProtector({ platform: "linux" }),
  });

  assert.deepEqual(await store.load(), createInheritedRuntimeSecretOverrides());
});

test("decrypt failures are diagnostic without echoing the protected value or provider secret", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "jukebox-secrets-corrupt-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const protectedSentinel = "ciphertext-sentinel";
  const providerSecret = "provider-secret-sentinel";
  await writeFile(
    path.join(directory, ADMIN_SECRETS_FILE_NAME),
    JSON.stringify({
      schemaVersion: 1,
      protection: "windows-dpapi-current-user",
      payload: protectedSentinel,
    }),
    "utf8",
  );
  const store = new DpapiSecretStore(directory, {
    protector: {
      async protect(value) {
        return value;
      },
      async unprotect(value) {
        throw new Error(`failed ${value} ${providerSecret}`);
      },
    },
  });

  await assert.rejects(
    store.load(),
    (error: unknown) => {
      assert.ok(error instanceof SecretStoreError);
      assert.equal(error.code, "SECRET_STORE_DECRYPT_FAILED");
      const diagnostic = `${error.message} ${String(error.cause)}`;
      assert.equal(diagnostic.includes(protectedSentinel), false);
      assert.equal(diagnostic.includes(providerSecret), false);
      assert.match(diagnostic, /解密|protection/i);
      return true;
    },
  );
});
