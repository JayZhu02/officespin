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
