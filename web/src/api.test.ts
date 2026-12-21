import { afterEach, describe, expect, it, vi } from "vitest";
import { adminApi, ApiError, jukeboxApi } from "./api";
import type { AdminSettingsResponse, UpdateAdminSettingsRequest } from "./types";
import { jukeboxSnapshot, nextTrack, playback } from "./test/fixtures";

afterEach(() => vi.unstubAllGlobals());

describe("jukeboxApi", () => {
  it("reads the consolidated jukebox snapshot", async () => {
    const response = jukeboxSnapshot();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(response)));
    vi.stubGlobal("fetch", fetchMock);

    await expect(jukeboxApi.getSnapshot()).resolves.toEqual(response);
    expect(fetchMock).toHaveBeenCalledWith("/api/snapshot", expect.objectContaining({
      credentials: "same-origin",
    }));
  });

  it("rejects malformed JSON without exposing the response body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not-json")));

    const error = await jukeboxApi.getSnapshot().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "INVALID_RESPONSE" });
    expect(String(error)).not.toContain("not-json");
  });

  it("consumes the stable player DTO without translating field names", async () => {
    const response = {
      authorized: true,
      playback,
      selectedDeviceId: "device-main",
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(response)));
    vi.stubGlobal("fetch", fetchMock);

    await expect(jukeboxApi.getPlayer()).resolves.toEqual(response);
    expect(fetchMock).toHaveBeenCalledWith("/api/player", expect.objectContaining({
      credentials: "same-origin",
    }));
  });

  it("reads the queue position and durationMs contract", async () => {
    const response = { currentlyPlaying: playback.item, items: [nextTrack] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(response))));

    const result = await jukeboxApi.getQueue();
    expect(result.items[0]).toMatchObject({ position: 1, durationMs: 226_000 });
  });

  it("sends control payloads as JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await jukeboxApi.selectDevice("device-speaker", true);
    expect(fetchMock).toHaveBeenCalledWith("/api/player/device", expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ deviceId: "device-speaker", play: true }),
    }));
  });

  it("preserves the server error code and message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: "SPOTIFY_RATE_LIMITED",
      message: "Spotify 请求过于频繁，请稍后重试。",
    }), { status: 429 })));

    const error = await jukeboxApi.getDevices().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 429,
      code: "SPOTIFY_RATE_LIMITED",
      message: "Spotify 请求过于频繁，请稍后重试。",
    });
  });

  it("searches tracks, adds to queue, and fetches recent request history", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        query: "晴天",
        items: [
          {
            id: "t1",
            uri: "spotify:track:t1",
            name: "晴天",
            artists: "周杰伦",
            album: "叶惠美",
            imageUrl: null,
            durationMs: 269_000,
            externalUrl: null,
            explicit: false,
            sourceLabel: "网易云音乐",
          },
        ],
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        alreadyQueued: false,
        trackName: "晴天",
        artists: "周杰伦",
        deviceName: "办公室音箱",
        requestedByName: "网页控制台",
        position: 1,
        estimatedWaitMs: 60_000,
        message: "已将“晴天”加入播放队列",
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        items: [
          {
            trackUri: "spotify:track:t1",
            trackName: "晴天",
            artists: "周杰伦",
            requestedByName: "小林",
            requestedAt: "2026-12-21T06:00:00.000Z",
          },
        ],
      })));
    vi.stubGlobal("fetch", fetchMock);

    const searchRes = await jukeboxApi.searchTracks("晴天");
    expect(searchRes.items[0]?.sourceLabel).toBe("网易云音乐");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/search?q=%E6%99%B4%E5%A4%A9",
      expect.objectContaining({ credentials: "same-origin" }),
    );

    const addRes = await jukeboxApi.addToQueue("spotify:track:t1");
    expect(addRes.ok).toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/queue/add",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ uri: "spotify:track:t1" }),
      }),
    );

    const historyRes = await jukeboxApi.getHistory(25);
    expect(historyRes.items[0]?.requestedByName).toBe("小林");
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/history?limit=25",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });
});

const adminSettings: AdminSettingsResponse = {
  schemaVersion: 1,
  revision: 4,
  settings: {
    activeChatPlatform: "dingtalk",
    feishu: {
      appId: "cli_feishu",
      requireMention: true,
      allowDirectMessages: false,
      adminOpenIds: ["ou_admin"],
    },
    dingtalk: {
      clientId: "ding-client",
      adminIds: ["manager"],
      queueLimit: 120,
      busyCooldownSeconds: 15,
    },
    spotify: {
      clientId: "spotify-client",
      deviceName: "办公室音箱",
      proxyUrl: "",
    },
    requestPolicy: {
      allowExplicit: false,
      deduplicateWindowMinutes: 30,
      searchSessionMinutes: 10,
    },
  },
  secrets: {
    "feishu.appSecret": { configured: true, source: "web" },
    "dingtalk.clientSecret": { configured: true, source: "environment" },
    "spotify.clientSecret": { configured: true, source: "environment" },
  },
  platforms: [
    { platform: "dingtalk", active: true, connected: true },
    { platform: "feishu", active: false, connected: false },
  ],
  bootstrap: {
    host: "127.0.0.1",
    port: 3000,
    dataDir: "C:\\officespin\\data",
    logDir: "C:\\officespin\\logs",
  },
  spotifyAuthorized: true,
};

describe("adminApi", () => {
  it("loads the redacted settings document", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(adminSettings)));
    vi.stubGlobal("fetch", fetchMock);

    await expect(adminApi.getSettings()).resolves.toEqual(adminSettings);
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/settings", expect.objectContaining({
      credentials: "same-origin",
    }));
  });

  it("sends revisioned settings and write-only secret operations", async () => {
    const response = { ...adminSettings, revision: 5 };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(response)));
    vi.stubGlobal("fetch", fetchMock);
    const payload: UpdateAdminSettingsRequest = {
      revision: 4,
      settings: adminSettings.settings,
      secrets: {
        "feishu.appSecret": { mode: "replace", value: "new-secret" },
        "spotify.clientSecret": { mode: "inherit" },
      },
    };

    await adminApi.updateSettings(payload);
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/settings", expect.objectContaining({
      method: "PUT",
      body: JSON.stringify(payload),
    }));
  });

  it("tests a candidate platform configuration without activating it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      ok: true,
      message: "连接成功",
    })));
    vi.stubGlobal("fetch", fetchMock);
    const payload = { settings: adminSettings.settings, secrets: {} };

    await adminApi.testChatPlatform("feishu", payload);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/chat-platforms/feishu/test",
      expect.objectContaining({ method: "POST", body: JSON.stringify(payload) }),
    );
  });

  it("activates a platform against the latest revision", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(adminSettings)));
    vi.stubGlobal("fetch", fetchMock);

    await adminApi.activateChatPlatform("dingtalk", 9);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/chat-platforms/dingtalk/activate",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ revision: 9 }) }),
    );
  });
});
