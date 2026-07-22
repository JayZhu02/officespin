import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, jukeboxApi } from "./api";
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
});
