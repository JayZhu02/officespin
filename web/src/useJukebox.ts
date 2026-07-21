import { useCallback, useEffect, useRef, useState } from "react";
import { jukeboxApi } from "./api";
import type {
  DeviceView,
  PlaybackView,
  PlayerAction,
  QueueItemView,
} from "./types";

export interface ToastMessage {
  id: number;
  tone: "error" | "success";
  message: string;
}

export const PLAYER_POLL_MS = 4_000;
export const DEVICES_POLL_MS = 15_000;
export const VOLUME_DEBOUNCE_MS = 260;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "操作失败，请稍后重试";
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

export function consumeSpotifyConnectionResult(): boolean {
  const url = new URL(window.location.href);
  if (url.searchParams.get("spotify") !== "connected") return false;

  url.searchParams.delete("spotify");
  const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(window.history.state, "", cleanUrl);
  return true;
}

export function useJukebox() {
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [playback, setPlayback] = useState<PlaybackView | null>(null);
  const [queue, setQueue] = useState<QueueItemView[]>([]);
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<PlayerAction | null>(null);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const playbackRef = useRef<PlaybackView | null>(null);
  const queueRef = useRef<QueueItemView[]>([]);
  const devicesRef = useRef<DeviceView[]>([]);
  const selectedDeviceIdRef = useRef<string | null>(null);
  const refreshInFlight = useRef(false);
  const devicesInFlight = useRef(false);
  const busyActionRef = useRef<PlayerAction | null>(null);
  const busyDeviceRef = useRef<string | null>(null);
  const volumeTimer = useRef<number | null>(null);
  const volumeRevision = useRef(0);
  const volumePending = useRef(false);
  const volumeRollback = useRef<number | null>(null);
  const delayedRefreshes = useRef<Set<number>>(new Set());
  const toastId = useRef(0);

  const commitPlayback = useCallback((value: PlaybackView | null) => {
    playbackRef.current = value;
    setPlayback(value);
  }, []);

  const commitQueue = useCallback((value: QueueItemView[]) => {
    queueRef.current = value;
    setQueue(value);
  }, []);

  const commitDevices = useCallback((value: DeviceView[]) => {
    devicesRef.current = value;
    setDevices(value);
  }, []);

  const commitSelectedDeviceId = useCallback((value: string | null) => {
    selectedDeviceIdRef.current = value;
    setSelectedDeviceId(value);
  }, []);

  const notify = useCallback((tone: ToastMessage["tone"], message: string) => {
    toastId.current += 1;
    setToast({ id: toastId.current, tone, message });
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  const scheduleRefresh = useCallback((callback: () => void, delay: number) => {
    const timer = window.setTimeout(() => {
      delayedRefreshes.current.delete(timer);
      callback();
    }, delay);
    delayedRefreshes.current.add(timer);
  }, []);

  const refreshPlayerAndQueue = useCallback(async (signal?: AbortSignal) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;

    try {
      const [playerResult, queueResult] = await Promise.allSettled([
        jukeboxApi.getPlayer(signal),
        jukeboxApi.getQueue(signal),
      ]);

      if (signal?.aborted) return;

      if (playerResult.status === "rejected") {
        if (!isAbortError(playerResult.reason)) throw playerResult.reason;
        return;
      }

      const player = playerResult.value;
      setAuthorized(player.authorized);

      if (!player.authorized) {
        commitSelectedDeviceId(null);
        commitPlayback(null);
        commitQueue([]);
        setSyncError(null);
        return;
      }

      const playerDeviceId = player.selectedDeviceId ?? player.playback?.device?.id;
      if (playerDeviceId) commitSelectedDeviceId(playerDeviceId);

      const nextPlayback = player.playback;
      if (
        volumePending.current &&
        playbackRef.current?.device &&
        nextPlayback?.device?.id === playbackRef.current.device.id
      ) {
        commitPlayback({
          ...nextPlayback,
          device: {
            ...nextPlayback.device,
            volumePercent: playbackRef.current.device.volumePercent,
          },
        });
      } else {
        commitPlayback(nextPlayback);
      }

      if (queueResult.status === "rejected") {
        if (!isAbortError(queueResult.reason)) throw queueResult.reason;
        return;
      }

      commitQueue(queueResult.value.items);
      setSyncError(null);
    } catch (error) {
      if (!isAbortError(error)) setSyncError(errorMessage(error));
    } finally {
      refreshInFlight.current = false;
      if (!signal?.aborted) setLoading(false);
    }
  }, [commitPlayback, commitQueue, commitSelectedDeviceId]);

  const refreshDevices = useCallback(async (signal?: AbortSignal) => {
    if (devicesInFlight.current) return;
    devicesInFlight.current = true;

    try {
      const response = await jukeboxApi.getDevices(signal);
      if (signal?.aborted) return;
      commitDevices(response.items);
      commitSelectedDeviceId(
        response.selectedDeviceId ?? response.items.find((device) => device.isSelected)?.id ?? null,
      );
    } catch (error) {
      if (!isAbortError(error)) setSyncError(errorMessage(error));
    } finally {
      devicesInFlight.current = false;
      if (!signal?.aborted) setDevicesLoading(false);
    }
  }, [commitDevices, commitSelectedDeviceId]);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([refreshPlayerAndQueue(), refreshDevices()]);
    } finally {
      setRefreshing(false);
    }
  }, [refreshDevices, refreshPlayerAndQueue]);

  const refreshQueue = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshPlayerAndQueue();
    } finally {
      setRefreshing(false);
    }
  }, [refreshPlayerAndQueue]);

  useEffect(() => {
    if (consumeSpotifyConnectionResult()) {
      notify("success", "Spotify 已连接，可以开始播放了");
    }
  }, [notify]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      refreshPlayerAndQueue(controller.signal),
      refreshDevices(controller.signal),
    ]);

    const playerTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshPlayerAndQueue(controller.signal);
      }
    }, PLAYER_POLL_MS);

    const devicesTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshDevices(controller.signal);
      }
    }, DEVICES_POLL_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void Promise.all([
          refreshPlayerAndQueue(controller.signal),
          refreshDevices(controller.signal),
        ]);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      controller.abort();
      window.clearInterval(playerTimer);
      window.clearInterval(devicesTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refreshDevices, refreshPlayerAndQueue]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const current = playbackRef.current;
      if (!current?.isPlaying || !current.item) return;
      const progressMs = Math.min(current.progressMs + 1_000, current.item.durationMs);
      if (progressMs === current.progressMs) return;
      commitPlayback({ ...current, progressMs });
    }, 1_000);

    return () => window.clearInterval(timer);
  }, [commitPlayback]);

  useEffect(() => () => {
    if (volumeTimer.current) window.clearTimeout(volumeTimer.current);
    for (const timer of delayedRefreshes.current) window.clearTimeout(timer);
    delayedRefreshes.current.clear();
  }, []);

  const runAction = useCallback(async (action: PlayerAction) => {
    if (busyActionRef.current) return;

    const previousPlayback = playbackRef.current;
    const previousQueue = queueRef.current;
    busyActionRef.current = action;
    setBusyAction(action);

    if (previousPlayback && (action === "play" || action === "pause")) {
      commitPlayback({ ...previousPlayback, isPlaying: action === "play" });
    } else if (previousPlayback && action === "next" && previousQueue[0]) {
      commitPlayback({
        ...previousPlayback,
        item: previousQueue[0],
        progressMs: 0,
      });
      commitQueue(previousQueue.slice(1));
    }

    try {
      await jukeboxApi.runAction(action);
      scheduleRefresh(() => void refreshPlayerAndQueue(), 350);
    } catch (error) {
      commitPlayback(previousPlayback);
      commitQueue(previousQueue);
      notify("error", `操作失败，播放状态已恢复：${errorMessage(error)}`);
    } finally {
      busyActionRef.current = null;
      setBusyAction(null);
    }
  }, [commitPlayback, commitQueue, notify, refreshPlayerAndQueue, scheduleRefresh]);

  const updateVolume = useCallback((volumePercent: number) => {
    const current = playbackRef.current;
    if (!current?.device || current.device.volumePercent === null || current.device.isRestricted) return;

    const safeVolume = Math.min(100, Math.max(0, Math.round(volumePercent)));
    if (!volumePending.current) volumeRollback.current = current.device.volumePercent;
    volumePending.current = true;
    volumeRevision.current += 1;
    const revision = volumeRevision.current;

    commitPlayback({
      ...current,
      device: { ...current.device, volumePercent: safeVolume },
    });

    if (volumeTimer.current) window.clearTimeout(volumeTimer.current);
    volumeTimer.current = window.setTimeout(() => {
      volumeTimer.current = null;
      void jukeboxApi.setVolume(safeVolume).then(() => {
        if (revision === volumeRevision.current) {
          volumePending.current = false;
          volumeRollback.current = null;
        } else if (volumePending.current) {
          volumeRollback.current = safeVolume;
        }
      }).catch((error: unknown) => {
        if (revision !== volumeRevision.current) return;

        const rollbackValue = volumeRollback.current;
        const latest = playbackRef.current;
        if (rollbackValue !== null && latest?.device) {
          commitPlayback({
            ...latest,
            device: { ...latest.device, volumePercent: rollbackValue },
          });
        }
        volumePending.current = false;
        volumeRollback.current = null;
        notify(
          "error",
          rollbackValue === null
            ? `音量调整失败：${errorMessage(error)}`
            : `音量调整失败，已恢复为 ${rollbackValue}%：${errorMessage(error)}`,
        );
      });
    }, VOLUME_DEBOUNCE_MS);
  }, [commitPlayback, notify]);

  const selectDevice = useCallback(async (deviceId: string) => {
    if (!deviceId || busyDeviceRef.current) return;
    const target = devicesRef.current.find((device) => device.id === deviceId);
    if (!target || target.isRestricted) {
      notify("error", "这个设备当前无法用于远程播放");
      return;
    }

    const previousId = selectedDeviceIdRef.current;
    const previousDevices = devicesRef.current;
    const wasPlaying = playbackRef.current?.isPlaying ?? false;
    busyDeviceRef.current = deviceId;
    setBusyDeviceId(deviceId);
    commitSelectedDeviceId(deviceId);
    commitDevices(previousDevices.map((device) => ({
      ...device,
      isSelected: device.id === deviceId,
    })));

    try {
      await jukeboxApi.selectDevice(deviceId, wasPlaying);
      notify("success", `已切换到 ${target.name}`);
      scheduleRefresh(() => void refreshAll(), 450);
    } catch (error) {
      commitSelectedDeviceId(previousId);
      commitDevices(previousDevices);
      notify("error", `设备切换失败，已恢复原选择：${errorMessage(error)}`);
    } finally {
      busyDeviceRef.current = null;
      setBusyDeviceId(null);
    }
  }, [commitDevices, commitSelectedDeviceId, notify, refreshAll, scheduleRefresh]);

  return {
    authorized,
    playback,
    queue,
    devices,
    selectedDeviceId,
    loading,
    devicesLoading,
    refreshing,
    syncError,
    busyAction,
    busyDeviceId,
    toast,
    dismissToast,
    refreshAll,
    refreshQueue,
    runAction,
    updateVolume,
    selectDevice,
  };
}
