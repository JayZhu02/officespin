import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { JsonlStructuredLogger } from "../src/structured-logger.js";

test("writes bounded JSONL records while redacting secrets and identifiers", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "jukebox-logger-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const now = Date.UTC(2026, 6, 21, 6);
  const logger = new JsonlStructuredLogger({
    component: "test",
    releaseId: "release-a",
    logDir: directory,
    now: () => now,
    pid: 123,
  });

  logger.error({
    eventCode: "TEST_FAILURE",
    userId: "raw-user-id",
    token: "raw-token",
    message: "safe message Bearer embedded-token sessionWebhook=https://oapi.dingtalk.com/private",
  });
  logger.thirdParty("warn", "sessionWebhook=raw-webhook", "SDK_OUTPUT");

  const files = await readdir(directory);
  assert.deepEqual(files, ["jukebox-2026-07-21-000.jsonl"]);
  const contents = await readFile(path.join(directory, files[0]!), "utf8");
  assert.equal(contents.includes("raw-user-id"), false);
  assert.equal(contents.includes("raw-token"), false);
  assert.equal(contents.includes("raw-webhook"), false);
  assert.equal(contents.includes("embedded-token"), false);
  assert.equal(contents.includes("oapi.dingtalk.com"), false);
  const records = contents.trim().split(/\r?\n/).map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(records[0]?.component, "test");
  assert.equal(records[0]?.releaseId, "release-a");
  assert.match(String(records[0]?.userId), /^hash:[a-f0-9]{16}$/);
  assert.equal(records[0]?.token, "[REDACTED]");
  assert.equal(records[1]?.eventCode, "SDK_OUTPUT");
  assert.match(String(records[1]?.fingerprint), /^[a-f0-9]{24}$/);
});

test("sanitizes secrets inside diagnostic strings without discarding safe context", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "jukebox-logger-text-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const logger = new JsonlStructuredLogger({
    component: "spotify",
    releaseId: "release-a",
    logDir: directory,
    now: () => Date.UTC(2026, 6, 21, 7),
    pid: 456,
  });
  const sensitive = {
    bearer: "bearer-value-should-not-survive",
    proxyUser: "proxy-user-should-not-survive",
    proxyPassword: "proxy-password-should-not-survive",
    queryToken: "query-token-should-not-survive",
    webhookSecret: "webhook-secret-should-not-survive",
    webhookPath: "webhook-path-should-not-survive",
    apiKey: "api-key-should-not-survive",
    inlineSecret: "inline-secret-should-not-survive",
    responseBody: "response-body-should-not-survive",
    responseBodyField: "response-field-should-not-survive",
    proxyAuthorization: "proxy-authorization-should-not-survive",
    fragmentToken: "fragment-token-should-not-survive",
    invalidErrorCode: "invalid code should-not-survive",
  };
  const safeHash = "hash:0123456789abcdef";
  const safeStatusUrl = "https://status.example.test/health?mode=diagnostic";
  const credentialUrl = [
    "http://",
    sensitive.proxyUser,
    ":",
    sensitive.proxyPassword,
    "@proxy.example.test:8080/api?access_token=",
    sensitive.queryToken,
    "&mode=diagnostic",
  ].join("");
  const webhookUrl = [
    "https://hooks.example.test/callback?webhook_secret=",
    sensitive.webhookSecret,
    "&attempt=2",
  ].join("");

  logger.error({
    eventCode: "SPOTIFY_NETWORK_FAILURE",
    errorCode: "ECONNRESET",
    message: [
      "upstream request failed",
      `Bearer ${sensitive.bearer}`,
      `proxy=${credentialUrl}`,
      webhookUrl,
      `client_secret=${sensitive.inlineSecret}`,
      `correlation=${safeHash}`,
      safeStatusUrl,
    ].join(" | "),
  });
  logger.error({
    eventCode: "SPOTIFY_RESPONSE_REJECTED",
    errorCode: sensitive.invalidErrorCode,
    message: `Spotify response body: {"detail":"${sensitive.responseBody}"}`,
  });
  logger.error({
    eventCode: "APP_STOP_FAILED",
    errorCodes: ["ETIMEDOUT", sensitive.invalidErrorCode],
    responseBody: { detail: sensitive.responseBodyField },
    message: [
      `Proxy-Authorization: Basic ${sensitive.proxyAuthorization}`,
      `https://accounts.example.test/callback#access_token=${sensitive.fragmentToken}&mode=safe`,
      `webhookUrl=https://hooks.example.test/services/${sensitive.webhookPath}`,
      `https://api.example.test/check?x-api-key=${sensitive.apiKey}&mode=safe`,
    ].join(" | "),
  });

  const [file] = (await readdir(directory)).filter((name) => name.endsWith(".jsonl"));
  assert.ok(file, "the logger should create a JSONL file");
  const records = (await readFile(path.join(directory, file), "utf8"))
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const serialized = JSON.stringify(records);
  for (const value of Object.values(sensitive)) {
    assert.equal(
      serialized.includes(value),
      false,
      "a sensitive diagnostic sample must not be persisted",
    );
  }

  const diagnostic = String(records[0]?.message);
  assert.equal(records[0]?.eventCode, "SPOTIFY_NETWORK_FAILURE");
  assert.equal(records[0]?.errorCode, "ECONNRESET");
  assert.equal(diagnostic.includes("upstream request failed"), true);
  assert.equal(diagnostic.includes("proxy.example.test:8080/api"), true);
  assert.equal(diagnostic.includes("mode=diagnostic"), true);
  assert.equal(diagnostic.includes("attempt=2"), true);
  assert.equal(diagnostic.includes(safeHash), true);
  assert.equal(diagnostic.includes(safeStatusUrl), true);
  assert.equal(records[1]?.eventCode, "SPOTIFY_RESPONSE_REJECTED");
  assert.equal(records[1]?.errorCode, "[REDACTED]");
  assert.equal(String(records[1]?.message).includes("[REDACTED]"), true);
  assert.equal(records[2]?.eventCode, "APP_STOP_FAILED");
  assert.deepEqual(records[2]?.errorCodes, ["ETIMEDOUT", "[REDACTED]"]);
  assert.equal(records[2]?.responseBody, "[REDACTED]");
  assert.equal(String(records[2]?.message).includes("accounts.example.test/callback"), true);
  assert.equal(String(records[2]?.message).includes("api.example.test/check"), true);
  assert.equal(String(records[2]?.message).includes("mode=safe"), true);
});

test("rotates at the size boundary and prunes only recognized expired log files", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "jukebox-rotation-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const current = Date.UTC(2026, 6, 21, 6);
  const oldLog = path.join(directory, "jukebox-2026-07-01-000.jsonl");
  const unrelated = path.join(directory, "keep.txt");
  await writeFile(oldLog, "old\n", "utf8");
  await writeFile(unrelated, "keep\n", "utf8");
  const oldTime = new Date(Date.UTC(2026, 6, 1));
  await utimes(oldLog, oldTime, oldTime);
  await utimes(unrelated, oldTime, oldTime);

  const logger = new JsonlStructuredLogger({
    component: "test",
    releaseId: "release-a",
    logDir: directory,
    maxFileBytes: 260,
    retentionDays: 14,
    maxTotalBytes: 10_000,
    now: () => current,
  });
  for (let index = 0; index < 4; index += 1) {
    logger.info({ eventCode: "ROTATE", message: "x".repeat(120), index });
  }

  const files = await readdir(directory);
  assert.equal(files.includes(path.basename(oldLog)), false);
  assert.equal(files.includes(path.basename(unrelated)), true);
  assert.ok(files.filter((file) => file.endsWith(".jsonl")).length >= 2);
});

test("enforces the total cap even when the configured file cap is larger", async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "jukebox-total-cap-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const logger = new JsonlStructuredLogger({
    component: "test",
    releaseId: "release-a",
    logDir: directory,
    maxFileBytes: 10_000,
    maxTotalBytes: 600,
    now: () => Date.UTC(2026, 6, 21, 6),
  });

  for (let index = 0; index < 12; index += 1) {
    logger.error({ eventCode: "BOUNDED", message: "x".repeat(120), index });
  }

  const files = (await readdir(directory)).filter((file) => file.endsWith(".jsonl"));
  const totalBytes = (await Promise.all(
    files.map(async (file) => (await stat(path.join(directory, file))).size),
  )).reduce((sum, size) => sum + size, 0);
  assert.ok(totalBytes <= 600, `expected at most 600 bytes, received ${totalBytes}`);
});
