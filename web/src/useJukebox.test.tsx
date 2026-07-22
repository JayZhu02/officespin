import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jukeboxApi } from "./api";
import { SnapshotDecodeError } from "./snapshot-codec";
import { RECOVERED_HOLD_MS } from "./sync-presentation";
import {
  activeDevice,
  jukeboxSnapshot,
  jukeboxSyncState,
  playback,
} from "./test/fixtures";
import {
  consumeSpotifyConnectionResult,
  CONTROL_STALE_MS,
  IDLE_POLL_MS,
  PLAYING_POLL_MS,
  useJukebox,
  VOLUME_DEBOUNCE_MS,
} from "./useJukebox";

vi.mock("./api", () => ({
  jukeboxApi: {
    getSnapshot: vi.fn(),
    getPlayer: vi.fn(),
    getQueue: vi.fn(),
    getDevices: vi.fn(),
    runAction: vi.fn(),
    setVolume: vi.fn(),
    selectDevice: vi.fn(),
  },
}));

const api = vi.mocked(jukeboxApi);

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
  api.getSnapshot.mockResolvedValue(jukeboxSnapshot());
  api.runAction.mockResolvedValue(undefined);
  api.setVolume.mockResolvedValue(undefined);
  api.selectDevice.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("OAuth result", () => {
  it("consumes the success marker without discarding other URL state", () => {
    window.history.replaceState(null, "", "/?spotify=connected&view=queue#next");
    expect(consumeSpotifyConnectionResult()).toBe(true);
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/?view=queue#next");
    expect(consumeSpotifyConnectionResult()).toBe(false);
  });
});

describe("useJukebox controls", () => {
  it("optimistically pauses and rolls back when the action fails", async () => {
    const request = deferred<void>();
    api.runAction.mockReturnValueOnce(request.promise);
    const { result } = renderHook(() => useJukebox());
    await waitFor(() => expect(result.current.loading).toBe(false));

    let actionPromise!: Promise<void>;
    act(() => {
      actionPromise = result.current.runAction("pause");
    });
    expect(result.current.playback?.isPlaying).toBe(false);
    expect(result.current.busyAction).toBe("pause");

    await act(async () => {
      request.reject(new Error("设备暂时不可用"));
      await actionPromise;
    });
    expect(result.current.playback?.isPlaying).toBe(true);
    expect(result.current.busyAction).toBeNull();
    expect(result.current.toast?.message).toContain("播放状态已恢复");
  });

  it("debounces volume updates and sends only the latest value", async () => {
    const { result } = renderHook(() => useJukebox());
    await waitFor(() => expect(result.current.loading).toBe(false));
    vi.useFakeTimers();

    act(() => {
      result.current.updateVolume(56);
      result.current.updateVolume(67);
    });
    expect(result.current.playback?.device?.volumePercent).toBe(67);
    expect(api.setVolume).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VOLUME_DEBOUNCE_MS - 1);
    });
    expect(api.setVolume).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(api.setVolume).toHaveBeenCalledTimes(1);
    expect(api.setVolume).toHaveBeenCalledWith(67);
  });

  it("optimistically selects an available device with the current play state", async () => {
    const request = deferred<void>();
    api.selectDevice.mockReturnValueOnce(request.promise);
    const { result } = renderHook(() => useJukebox());
    await waitFor(() => expect(result.current.devicesLoading).toBe(false));

    let selectPromise!: Promise<void>;
    act(() => {
      selectPromise = result.current.selectDevice("device-speaker");
    });
    expect(result.current.selectedDeviceId).toBe("device-speaker");
    expect(result.current.busyDeviceId).toBe("device-speaker");
    expect(api.selectDevice).toHaveBeenCalledWith("device-speaker", true);

    await act(async () => {
      request.resolve(undefined);
      await selectPromise;
    });
    expect(result.current.busyDeviceId).toBeNull();
    expect(result.current.toast?.message).toContain("会议室音箱");
  });

  it("keeps the last device selection when a stale snapshot has no active device", async () => {
    const { result } = renderHook(() => useJukebox());
    await waitFor(() => expect(result.current.selectedDeviceId).toBe(activeDevice.id));

    api.getSnapshot.mockResolvedValueOnce(jukeboxSnapshot({
      playback: { isPlaying: false, progressMs: 0, item: null, device: null },
      devices: [],
      selectedDeviceId: null,
      sync: jukeboxSyncState({
        status: "stale",
        lastSuccessfulAt: new Date().toISOString(),
        nextRetryAt: null,
        consecutiveFailures: 1,
        staleResources: ["playback", "devices"],
      }),
    }));

    await act(async () => {
      await result.current.refreshAll();
    });

    expect(result.current.selectedDeviceId).toBe(activeDevice.id);
    expect(result.current.devices).toHaveLength(2);
  });

  it("clears a missing device selection after a fresh snapshot", async () => {
    const { result } = renderHook(() => useJukebox());
    await waitFor(() => expect(result.current.selectedDeviceId).toBe(activeDevice.id));

    api.getSnapshot.mockResolvedValueOnce(jukeboxSnapshot({
      playback: { isPlaying: false, progressMs: 0, item: null, device: null },
      devices: [],
      selectedDeviceId: null,
      sync: jukeboxSyncState({
        status: "fresh",
        lastSuccessfulAt: new Date().toISOString(),
        nextRetryAt: null,
        consecutiveFailures: 0,
        staleResources: [],
      }),
    }));

    await act(async () => {
      await result.current.refreshAll();
    });

    expect(result.current.selectedDeviceId).toBeNull();
    expect(result.current.devices).toEqual([]);
  });

  it("uses per-resource timestamps to disable only affected controls", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-07-21T06:00:00.000Z");
    vi.setSystemTime(now);
    api.getSnapshot.mockResolvedValueOnce(jukeboxSnapshot({
      sync: jukeboxSyncState({
        status: "stale",
        lastSuccessfulAt: now.toISOString(),
        resourceLastSuccessfulAt: {
          playback: new Date(now.getTime() - CONTROL_STALE_MS - 1).toISOString(),
          queue: now.toISOString(),
          devices: now.toISOString(),
        },
        staleResources: ["playback"],
      }),
    }));

    const { result } = renderHook(() => useJukebox());
    await flushPromises();

    expect(result.current.playbackControlsDisabled).toBe(true);
    expect(result.current.deviceControlsDisabled).toBe(false);
    expect(result.current.queueStale).toBe(false);
  });

  it("does not disable playback when only devices and queue are expired", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-07-21T06:00:00.000Z");
    vi.setSystemTime(now);
    api.getSnapshot.mockResolvedValueOnce(jukeboxSnapshot({
      sync: jukeboxSyncState({
        status: "stale",
        lastSuccessfulAt: now.toISOString(),
        resourceLastSuccessfulAt: {
          playback: now.toISOString(),
          queue: new Date(now.getTime() - 60_001).toISOString(),
          devices: new Date(now.getTime() - 60_001).toISOString(),
        },
        staleResources: ["queue", "devices"],
      }),
    }));

    const { result } = renderHook(() => useJukebox());
    await flushPromises();

    expect(result.current.playbackControlsDisabled).toBe(false);
    expect(result.current.deviceControlsDisabled).toBe(true);
    expect(result.current.queueStale).toBe(true);
  });

  it("keeps the player data through a rejected future snapshot and exposes recovery states", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-21T06:00:00.000Z"));
    const { result } = renderHook(() => useJukebox());
    await flushPromises();
    const rememberedTrack = result.current.playback?.item?.name;

    api.getSnapshot.mockRejectedValueOnce(
      new SnapshotDecodeError("UNSUPPORTED_SNAPSHOT_VERSION"),
    );
    await act(async () => {
      await result.current.refreshAll();
    });
    expect(result.current.playback?.item?.name).toBe(rememberedTrack);
    expect(result.current.syncUiStatus).toBe("waiting");

    const recovery = deferred<ReturnType<typeof jukeboxSnapshot>>();
    api.getSnapshot.mockReturnValueOnce(recovery.promise);
    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.refreshAll();
    });
    expect(result.current.syncUiStatus).toBe("probing");

    await act(async () => {
      recovery.resolve(jukeboxSnapshot());
      await refreshPromise;
    });
    expect(result.current.syncUiStatus).toBe("recovered");

    await act(async () => vi.advanceTimersByTimeAsync(RECOVERED_HOLD_MS));
    expect(result.current.syncUiStatus).toBe("fresh");
  });
});

describe("useJukebox adaptive snapshot polling", () => {
  const startTime = new Date("2026-07-21T06:00:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(startTime);
    api.getSnapshot.mockResolvedValue(jukeboxSnapshot({
      sync: jukeboxSyncState({
        status: "fresh",
        lastSuccessfulAt: startTime.toISOString(),
        nextRetryAt: null,
        consecutiveFailures: 0,
        staleResources: [],
      }),
    }));
  });

  it("polls playing snapshots after 5 seconds and idle snapshots after 15 seconds", async () => {
    const { result } = renderHook(() => useJukebox());
    await flushPromises();
    expect(result.current.playback?.isPlaying).toBe(true);
    expect(api.getSnapshot).toHaveBeenCalledTimes(1);

    api.getSnapshot.mockResolvedValueOnce(jukeboxSnapshot({
      playback: { ...playback, isPlaying: false },
      sync: jukeboxSyncState({
        status: "fresh",
        lastSuccessfulAt: new Date(startTime.getTime() + PLAYING_POLL_MS).toISOString(),
        nextRetryAt: null,
        consecutiveFailures: 0,
        staleResources: [],
      }),
    }));
    await act(async () => vi.advanceTimersByTimeAsync(PLAYING_POLL_MS));
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
    expect(result.current.playback?.isPlaying).toBe(false);

    await act(async () => vi.advanceTimersByTimeAsync(IDLE_POLL_MS - 1));
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(api.getSnapshot).toHaveBeenCalledTimes(3);
  });

  it("uses nextRetryAt and allows only the scheduled retry", async () => {
    renderHook(() => useJukebox());
    await flushPromises();

    const retryAt = startTime.getTime() + PLAYING_POLL_MS + 30_000;
    api.getSnapshot.mockResolvedValueOnce(jukeboxSnapshot({
      sync: jukeboxSyncState({
        status: "rate_limited",
        lastSuccessfulAt: startTime.toISOString(),
        nextRetryAt: new Date(retryAt).toISOString(),
        consecutiveFailures: 1,
        staleResources: ["playback", "queue", "devices"],
      }),
    }));
    await act(async () => vi.advanceTimersByTimeAsync(PLAYING_POLL_MS));
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);

    await act(async () => vi.advanceTimersByTimeAsync(29_999));
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(api.getSnapshot).toHaveBeenCalledTimes(3);
  });

  it("uses nextCheckAt for a safe local check without waiting for the upstream gate", async () => {
    renderHook(() => useJukebox());
    await flushPromises();

    const localCheckAt = startTime.getTime() + PLAYING_POLL_MS + 5_000;
    const upstreamRetryAt = startTime.getTime() + PLAYING_POLL_MS + 300_000;
    api.getSnapshot.mockResolvedValueOnce(jukeboxSnapshot({
      sync: jukeboxSyncState({
        status: "offline",
        lastSuccessfulAt: startTime.toISOString(),
        nextCheckAt: new Date(localCheckAt).toISOString(),
        nextRetryAt: new Date(upstreamRetryAt).toISOString(),
        consecutiveFailures: 3,
        staleResources: ["playback", "queue", "devices"],
      }),
    }));

    await act(async () => vi.advanceTimersByTimeAsync(PLAYING_POLL_MS));
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);

    await act(async () => vi.advanceTimersByTimeAsync(4_999));
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(api.getSnapshot).toHaveBeenCalledTimes(3);
  });

  it("ignores an expired retry time when a future local check is available", async () => {
    const { result } = renderHook(() => useJukebox());
    await flushPromises();

    const snapshotAt = startTime.getTime() + PLAYING_POLL_MS;
    const localCheckAt = snapshotAt + 7_000;
    api.getSnapshot.mockResolvedValueOnce(jukeboxSnapshot({
      sync: jukeboxSyncState({
        status: "offline",
        lastSuccessfulAt: startTime.toISOString(),
        nextCheckAt: new Date(localCheckAt).toISOString(),
        nextRetryAt: new Date(snapshotAt - 1_000).toISOString(),
        consecutiveFailures: 3,
        staleResources: ["playback", "queue", "devices"],
      }),
    }));

    await act(async () => vi.advanceTimersByTimeAsync(PLAYING_POLL_MS));
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
    expect(result.current.secondsUntilRetry).toBe(7);

    await act(async () => vi.advanceTimersByTimeAsync(6_999));
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(api.getSnapshot).toHaveBeenCalledTimes(3);
  });

  it("uses an earlier upstream retry immediately after connectivity recovers", async () => {
    renderHook(() => useJukebox());
    await flushPromises();

    const upstreamRetryAt = startTime.getTime() + PLAYING_POLL_MS + 2_000;
    const nextLocalCheckAt = startTime.getTime() + PLAYING_POLL_MS + 5_000;
    api.getSnapshot.mockResolvedValueOnce(jukeboxSnapshot({
      sync: jukeboxSyncState({
        status: "offline",
        lastSuccessfulAt: startTime.toISOString(),
        nextCheckAt: new Date(nextLocalCheckAt).toISOString(),
        nextRetryAt: new Date(upstreamRetryAt).toISOString(),
        consecutiveFailures: 3,
        staleResources: ["playback", "queue", "devices"],
      }),
    }));

    await act(async () => vi.advanceTimersByTimeAsync(PLAYING_POLL_MS));
    await act(async () => vi.advanceTimersByTimeAsync(1_999));
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(api.getSnapshot).toHaveBeenCalledTimes(3);
  });

  it("retains the last snapshot and disables controls after 15 seconds without success", async () => {
    const { result } = renderHook(() => useJukebox());
    await flushPromises();
    const rememberedTrack = result.current.playback?.item?.name;
    api.getSnapshot.mockRejectedValue(new Error("代理不可用"));

    await act(async () => vi.advanceTimersByTimeAsync(PLAYING_POLL_MS));
    expect(result.current.sync?.status).toBe("offline");
    expect(result.current.playback?.item?.name).toBe(rememberedTrack);
    expect(result.current.controlsDisabled).toBe(false);

    await act(async () => vi.advanceTimersByTimeAsync(CONTROL_STALE_MS - PLAYING_POLL_MS + 1_001));
    expect(result.current.playback?.item?.name).toBe(rememberedTrack);
    expect(result.current.controlsDisabled).toBe(true);
    expect(result.current.secondsUntilRetry).not.toBeNull();
  });

  it("stops polling while hidden and refreshes immediately when visible again", async () => {
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    renderHook(() => useJukebox());
    await flushPromises();
    expect(api.getSnapshot).toHaveBeenCalledTimes(1);

    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(api.getSnapshot).toHaveBeenCalledTimes(1);

    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
  });

  it("refreshes immediately when the browser reports that the network recovered", async () => {
    renderHook(() => useJukebox());
    await flushPromises();
    expect(api.getSnapshot).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });
    expect(api.getSnapshot).toHaveBeenCalledTimes(2);
  });
});
