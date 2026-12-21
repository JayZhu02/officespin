import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { matchBlockedTerm } from "../src/jukebox-service.js";
import { LyricsService, parseLrcLyrics } from "../src/lyrics-service.js";
import {
  OfficeAutomationRunner,
  OfficeAutomationStore,
  isMinuteInWindow,
  parseOfficeAutomationSettings,
} from "../src/office-automation.js";

test("parses synced LRC timestamps including multi-timestamp lines and caches LRCLIB responses", async () => {
  const parsed = parseLrcLyrics("[00:12.50][01:05.00]故事的小黄花\n[00:16.20]从出生那年就飘着");
  assert.deepEqual(parsed, [
    { timeMs: 12_500, text: "故事的小黄花" },
    { timeMs: 16_200, text: "从出生那年就飘着" },
    { timeMs: 65_000, text: "故事的小黄花" },
  ]);

  let calls = 0;
  const service = new LyricsService({
    httpClient: async () => {
      calls += 1;
      return {
        status: 200,
        data: {
          syncedLyrics: "[00:10.00]刮风这天我试过握着你手",
          plainLyrics: "刮风这天我试过握着你手",
        },
      };
    },
  });

  const first = await service.lookup({ trackName: "晴天", artistName: "周杰伦", durationMs: 269_000 });
  const second = await service.lookup({ trackName: "晴天", artistName: "周杰伦", durationMs: 269_000 });
  assert.equal(first.found, true);
  assert.equal(first.synced, true);
  assert.equal(first.lines[0]?.text, "刮风这天我试过握着你手");
  assert.equal(second.found, true);
  assert.equal(calls, 1, "second identical lookup should hit LRU cache");
});

test("OfficeAutomationStore persists validated settings and rejects invalid HH:MM times", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "officespin-auto-"));
  try {
    const store = new OfficeAutomationStore(dir);
    await store.initialize();
    const updated = await store.updateSettings({
      autoDjEnabled: true,
      autoDjMood: "午休歌单",
      quietHoursEnabled: true,
      quietStart: "12:00",
      quietEnd: "13:30",
      quietVolume: 18,
      autoPauseEnabled: true,
      autoPauseTime: "19:00",
      dailySummaryEnabled: true,
      blockedTerms: ["学猫叫", "学猫叫", "spotify:track:blocked123"],
    });
    assert.equal(updated.autoDjEnabled, true);
    assert.equal(updated.quietVolume, 18);
    assert.equal(updated.dailySummaryEnabled, true);
    assert.deepEqual(updated.blockedTerms, ["学猫叫", "spotify:track:blocked123"]);
    assert.deepEqual(store.getCurrentSettings(), updated);

    const reloaded = new OfficeAutomationStore(dir);
    const loaded = await reloaded.initialize();
    assert.deepEqual(loaded, updated);

    assert.throws(
      () => parseOfficeAutomationSettings({ ...updated, autoPauseTime: "25:99" }),
      /HH:MM/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("OfficeAutomationRunner executes quiet-hours volume duck/restore, off-work pause, and Auto-DJ", async () => {
  assert.equal(isMinuteInWindow(750, 720, 810), true);
  assert.equal(isMinuteInWindow(820, 720, 810), false);
  assert.equal(isMinuteInWindow(30, 1380, 120), true); // overnight window

  let volume = 55;
  let isPlaying = true;
  let pausedCalls = 0;
  let resumedCalls = 0;
  const volumeCalls: number[] = [];
  const autoDjCalls: string[] = [];

  const settings = {
    autoDjEnabled: true,
    autoDjMood: "轻音乐",
    quietHoursEnabled: true,
    quietStart: "12:00",
    quietEnd: "13:30",
    quietVolume: 20,
    autoPauseEnabled: true,
    autoPauseTime: "19:00",
    dailySummaryEnabled: true,
    blockedTerms: [],
  };

  let dailySummaryCalls = 0;

  const runner = new OfficeAutomationRunner({
    store: { getSettings: async () => settings },
    onDailySummary: async () => {
      dailySummaryCalls += 1;
    },
    spotify: {
      isAuthorized: () => true,
      getPlaybackState: async () => ({
        is_playing: isPlaying,
        progress_ms: 10_000,
        item: null,
        device: {
          id: "dev1",
          name: "办公室音箱",
          type: "Computer",
          is_active: true,
          is_private_session: false,
          is_restricted: false,
          volume_percent: volume,
        },
      }),
      getQueue: async () => ({ currently_playing: null, queue: [] }),
      pause: async () => {
        pausedCalls += 1;
        isPlaying = false;
      },
      resume: async () => {
        resumedCalls += 1;
        isPlaying = true;
      },
      setVolume: async (next) => {
        volume = next;
        volumeCalls.push(next);
      },
    },
    jukebox: {
      queueRandomForWeb: async () => {
        autoDjCalls.push("random");
      },
      queuePlaylistForWeb: async (mood) => {
        autoDjCalls.push(`mood:${mood}`);
      },
    },
  });

  // 12:15 -> enter quiet hours -> lower volume 55 -> 20
  await runner.tick(new Date(2026, 11, 21, 12, 15, 0));
  assert.deepEqual(volumeCalls, [20]);

  // 13:35 -> exit quiet hours -> restore 55
  await runner.tick(new Date(2026, 11, 21, 13, 35, 0));
  assert.deepEqual(volumeCalls, [20, 55]);

  // 15:00 -> playback idle + queue empty -> Auto-DJ picks and resumes
  isPlaying = false;
  await runner.tick(new Date(2026, 11, 21, 15, 0, 0));
  assert.deepEqual(autoDjCalls, ["random"]);
  assert.equal(resumedCalls, 1);

  // 19:01 -> off-work auto-pause + daily summary trigger once
  isPlaying = true;
  await runner.tick(new Date(2026, 11, 21, 19, 1, 0));
  await runner.tick(new Date(2026, 11, 21, 19, 1, 30));
  assert.equal(pausedCalls, 1);
  assert.equal(dailySummaryCalls, 1);
});

test("matchBlockedTerm blocks by Simplified/Traditional title, artist alias, and Spotify URI", () => {
  const track = {
    id: "abc1234567890123456789",
    uri: "spotify:track:abc1234567890123456789",
    name: "學貓叫 (Remix)",
    duration_ms: 200_000,
    explicit: false,
    artists: [{ id: "a1", name: "Jay Chou" }],
  };

  assert.equal(matchBlockedTerm(track, ["学猫叫"]), "学猫叫");
  assert.equal(matchBlockedTerm(track, ["周杰伦"]), "周杰伦");
  assert.equal(matchBlockedTerm(track, ["spotify:track:abc1234567890123456789"]), "spotify:track:abc1234567890123456789");
  assert.equal(matchBlockedTerm(track, ["晴天", "林俊杰"]), null);
});
