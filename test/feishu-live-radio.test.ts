import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { parseCommand } from "../src/commands.js";
import { type FeishuCard2 } from "../src/feishu-cards.js";
import {
  buildRadioFingerprint,
  FeishuLiveRadioManager,
} from "../src/feishu-live-radio.js";
import type { JukeboxReply } from "../src/jukebox-reply.js";
import { OfficeAutomationRunner, OfficeAutomationStore } from "../src/office-automation.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

function sampleTrack(id: string, name: string): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name,
    duration_ms: 210_000,
    explicit: false,
    artists: [{ id: `artist-${id}`, name: "周杰伦" }],
    album: { name: "叶惠美" },
  };
}

function radioReply(trackId: string, progressMs: number): Extract<JukeboxReply, { kind: "radio" }> {
  return {
    kind: "radio",
    text: "radio",
    playback: {
      is_playing: true,
      progress_ms: progressMs,
      item: sampleTrack(trackId, `Track ${trackId}`),
      device: {
        id: "dev-1",
        is_active: true,
        is_private_session: false,
        is_restricted: false,
        name: "办公室音箱",
        type: "Computer",
        volume_percent: 40,
      },
    },
    currentlyPlayingRequestedByName: "小林",
    upcoming: [],
    totalUpcoming: 0,
    skipVoteThreshold: 1,
    currentSkipVotes: 0,
  };
}

test("FeishuLiveRadioManager persists tracked cards, skips unchanged fingerprints, and prunes deleted cards", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "officespin-live-radio-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  let currentReply = radioReply("t1", 10_000);
  const patched: Array<{ messageId: string; card: FeishuCard2 }> = [];
  let patchMode: "patched" | "not_found" = "patched";

  const manager = new FeishuLiveRadioManager({
    dataDir: dir,
    isReady: () => true,
    getRadioSnapshot: async () => currentReply,
    resolveCovers: async () => new Map(),
    patchCard: async (messageId, card) => {
      if (patchMode === "not_found") return "not_found";
      patched.push({ messageId, card });
      return "patched";
    },
  });
  await manager.initialize();
  manager.track("oc_group_1", "om_radio_1");

  // First refresh patches once.
  assert.equal(await manager.refreshAll(false), 1);
  assert.equal(patched.length, 1);

  // Same 15s progress bucket and same track -> skipped without extra API call.
  currentReply = radioReply("t1", 12_000);
  assert.equal(buildRadioFingerprint(currentReply), buildRadioFingerprint(radioReply("t1", 10_000)));
  assert.equal(await manager.refreshAll(false), 0);
  assert.equal(patched.length, 1);

  // Track changes -> patches immediately.
  currentReply = radioReply("t2", 1_000);
  assert.equal(await manager.refreshAll(false), 1);
  assert.equal(patched.length, 2);

  // Deleted card returns not_found -> automatically pruned from tracking.
  patchMode = "not_found";
  assert.equal(await manager.refreshAll(true), 0);
  assert.equal(manager.listTracked().length, 0);
  assert.equal(manager.getChatIdForMessage("om_radio_1"), undefined);

  // Reloading from disk reflects persisted state cleanly.
  manager.track("oc_group_2", "om_radio_2");
  await manager.flush();
  const reloaded = new FeishuLiveRadioManager({
    dataDir: dir,
    isReady: () => true,
    getRadioSnapshot: async () => currentReply,
    resolveCovers: async () => new Map(),
    patchCard: async () => "patched",
  });
  await reloaded.initialize();
  assert.equal(reloaded.getChatIdForMessage("om_radio_2"), "oc_group_2");
});

test("parses new Feishu-friendly commands (lyrics, radio, automation, switchDevice) and overtime auto-pause skip", async (t) => {
  assert.deepEqual(parseCommand("歌词"), { kind: "lyrics" });
  assert.deepEqual(parseCommand("实时面板"), { kind: "radio" });
  assert.deepEqual(parseCommand("电台大屏"), { kind: "radio" });
  assert.deepEqual(parseCommand("自动化"), { kind: "automation" });
  assert.deepEqual(parseCommand("加班模式"), { kind: "automation" });
  assert.deepEqual(parseCommand("切换设备 会议室音箱"), {
    kind: "switchDevice",
    query: "会议室音箱",
  });

  const dir = await mkdtemp(path.join(tmpdir(), "officespin-overtime-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new OfficeAutomationStore(dir, {
    autoDjEnabled: false,
    autoDjMood: "轻音乐",
    quietHoursEnabled: false,
    quietStart: "12:00",
    quietEnd: "13:30",
    quietVolume: 20,
    autoPauseEnabled: true,
    autoPauseTime: "19:00",
    dailySummaryEnabled: false,
    blockedTerms: [],
  });
  let pauseCount = 0;
  const runner = new OfficeAutomationRunner({
    store,
    spotify: {
      isAuthorized: () => true,
      getPlaybackState: async () => ({
        is_playing: true,
        progress_ms: 10_000,
        item: sampleTrack("t1", "晴天"),
        device: {
          id: "d1",
          is_active: true,
          is_private_session: false,
          is_restricted: false,
          name: "音箱",
          type: "Computer",
          volume_percent: 40,
        },
      }),
      getQueue: async () => ({ currently_playing: null, queue: [] }),
      pause: async () => {
        pauseCount += 1;
      },
      resume: async () => undefined,
      setVolume: async () => undefined,
    },
    jukebox: {
      queueRandomForWeb: async () => undefined,
      queuePlaylistForWeb: async () => undefined,
    },
  });

  const todayAt19 = new Date(2026, 11, 22, 19, 1, 0);
  runner.skipTodayAutoPause(todayAt19);
  assert.equal(runner.isTodayAutoPauseSkipped(todayAt19), true);
  await runner.tick(todayAt19);
  assert.equal(pauseCount, 0, "overtime skip should prevent today's scheduled auto-pause");

  // Tomorrow's 19:00 still triggers normally.
  const tomorrowAt19 = new Date(2026, 11, 23, 19, 1, 0);
  assert.equal(runner.isTodayAutoPauseSkipped(tomorrowAt19), false);
  await runner.tick(tomorrowAt19);
  assert.equal(pauseCount, 1);
});
