import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jukeboxApi } from "./api";
import { activeDevice, nextTrack, playback, speakerDevice } from "./test/fixtures";
import { consumeSpotifyConnectionResult, useJukebox, VOLUME_DEBOUNCE_MS } from "./useJukebox";

vi.mock("./api", () => ({
  jukeboxApi: {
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

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  api.getPlayer.mockResolvedValue({
    authorized: true,
    playback,
    selectedDeviceId: activeDevice.id,
  });
  api.getQueue.mockResolvedValue({ currentlyPlaying: playback.item, items: [nextTrack] });
  api.getDevices.mockResolvedValue({
    items: [activeDevice, speakerDevice],
    selectedDeviceId: activeDevice.id,
  });
  api.runAction.mockResolvedValue(undefined);
  api.setVolume.mockResolvedValue(undefined);
  api.selectDevice.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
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

  it("keeps the last device selection when playback temporarily has no active device", async () => {
    const { result } = renderHook(() => useJukebox());
    await waitFor(() => expect(result.current.selectedDeviceId).toBe(activeDevice.id));

    api.getPlayer.mockResolvedValueOnce({
      authorized: true,
      playback: {
        isPlaying: false,
        progressMs: 0,
        item: null,
        device: null,
      },
      selectedDeviceId: null,
    });
    api.getDevices.mockRejectedValueOnce(new Error("设备列表暂时不可用"));

    await act(async () => {
      await result.current.refreshAll();
    });

    expect(result.current.selectedDeviceId).toBe(activeDevice.id);
  });
});
