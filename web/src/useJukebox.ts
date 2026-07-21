import { useCallback, useEffect, useRef, useState } from "react";
import { jukeboxApi } from "./api";
import type {
  DeviceView,
  JukeboxSnapshot,
  PlaybackView,
  PlayerAction,
  QueueItemView,
  SyncState,
} from "./types";

export interface ToastMessage {
  id: number;
  tone: "error" | "success";
  message: string;
}

export const PLAYING_POLL_MS = 5_000;
export const IDLE_POLL_MS = 15_000;
export const FALLBACK_RETRY_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;
export const CONTROL_STALE_MS = 15_000;
export const VOLUME_DEBOUNCE_MS = 260;

interface RefreshDecision {
  delayMs: number;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return "操作失败，请稍后重试";
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "AbortError"
    : typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

function retryDelayFromServer(sync: SyncState, now: number): number | null {
  const timestamp = earliestScheduledAt(sync);
  if (timestamp === null) return null;
  if (!Number.isFinite(timestamp) || timestamp <= now) return null;
  return Math.max(250, timestamp - now);
}

function earliestScheduledAt(sync: SyncState): number | null {
  const candidates = [sync.nextCheckAt, sync.nextRetryAt]
    .filter((value): value is string => Boolean(value))
    .map((value) => Date.parse(value))
    .filter(Number.isFinite);
  return candidates.length > 0 ? Math.min(...candidates) : null;
}

function controlsAreStale(sync: SyncState | null, now: number): boolean {
  if (!sync?.lastSuccessfulAt) return true;
  const lastSuccessfulAt = Date.parse(sync.lastSuccessfulAt);
  return !Number.isFinite(lastSuccessfulAt) || now - lastSuccessfulAt > CONTROL_STALE_MS;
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
  const [sync, setSync] = useState<SyncState | null>(null);
  const [syncNow, setSyncNow] = useState(() => Date.now());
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
  const syncRef = useRef<SyncState | null>(null);
  const requestInFlight = useRef<Promise<RefreshDecision> | null>(null);
  const pollTimer = useRef<number | null>(null);
  const fallbackRetryIndex = useRef(0);
  const busyActionRef = useRef<PlayerAction | null>(null);
  const busyDeviceRef = useRef<string | null>(null);
  const volumeTimer = useRef<number | null>(null);
  const volumeRevision = useRef(0);
  const volumePending = useRef(false);
  const volumeRollback = useRef<number | null>(null);
  const delayedRefreshes = useRef<Set<number>>(new Set());
  const toastId = useRef(0);
  const pollCycleRef = useRef<(showRefreshing?: boolean, signal?: AbortSignal) => Promise<void>>(
    async () => undefined,
  );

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

  const commitSync = useCallback((value: SyncState) => {
    syncRef.current = value;
    setSync(value);
    setSyncNow(Date.now());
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

  const commitSnapshot = useCallback((snapshot: JukeboxSnapshot) => {
    setAuthorized(snapshot.authorized);
    commitSync(snapshot.sync);
    setSyncError(null);

    if (!snapshot.authorized) {
      commitSelectedDeviceId(null);
      commitPlayback(null);
      commitQueue([]);
      commitDevices([]);
      return;
    }

    const staleResources = new Set(snapshot.sync.staleResources);
    const nextPlayback = snapshot.playback;
    if (!staleResources.has("playback") || nextPlayback !== null || playbackRef.current === null) {
      if (
        volumePending.current
        && playbackRef.current?.device
        && nextPlayback?.device?.id === playbackRef.current.device.id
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
    }

    if (!staleResources.has("queue") || snapshot.queue.items.length > 0 || queueRef.current.length === 0) {
      commitQueue(snapshot.queue.items);
    }
    if (!staleResources.has("devices") || snapshot.devices.length > 0 || devicesRef.current.length === 0) {
      commitDevices(snapshot.devices);
    }

    const nextSelectedDeviceId = snapshot.selectedDeviceId
      ?? snapshot.devices.find((device) => device.isSelected)?.id
      ?? snapshot.playback?.device?.id
      ?? null;
    if (nextSelectedDeviceId || !staleResources.has("devices")) {
      commitSelectedDeviceId(nextSelectedDeviceId);
    }
  }, [commitDevices, commitPlayback, commitQueue, commitSelectedDeviceId, commitSync]);

  const requestSnapshot = useCallback((signal?: AbortSignal): Promise<RefreshDecision> => {
    if (requestInFlight.current) return requestInFlight.current;

    const operation = (async (): Promise<RefreshDecision> => {
      try {
        const snapshot = await jukeboxApi.getSnapshot(signal);
        if (signal?.aborted) return { delayMs: IDLE_POLL_MS };

        commitSnapshot(snapshot);
        if (snapshot.sync.status === "fresh") {
          fallbackRetryIndex.current = 0;
          return { delayMs: snapshot.playback?.isPlaying ? PLAYING_POLL_MS : IDLE_POLL_MS };
        }

        const now = Date.now();
        const serverDelay = retryDelayFromServer(snapshot.sync, now);
        if (serverDelay !== null) return { delayMs: serverDelay };

        const retryIndex = Math.min(fallbackRetryIndex.current, FALLBACK_RETRY_MS.length - 1);
        const delayMs = FALLBACK_RETRY_MS[retryIndex] ?? FALLBACK_RETRY_MS.at(-1) ?? 60_000;
        fallbackRetryIndex.current += 1;
        const effectiveSync = {
          ...snapshot.sync,
          nextCheckAt: new Date(now + delayMs).toISOString(),
        };
        commitSync(effectiveSync);
        return { delayMs };
      } catch (error) {
        if (isAbortError(error)) return { delayMs: IDLE_POLL_MS };

        const now = Date.now();
        const retryIndex = Math.min(fallbackRetryIndex.current, FALLBACK_RETRY_MS.length - 1);
        const delayMs = FALLBACK_RETRY_MS[retryIndex] ?? FALLBACK_RETRY_MS.at(-1) ?? 60_000;
        fallbackRetryIndex.current += 1;
        const previousSync = syncRef.current;
        const nextCheckAt = new Date(now + delayMs).toISOString();
        commitSync({
          status: "offline",
          lastSuccessfulAt: previousSync?.lastSuccessfulAt ?? null,
          resourceLastSuccessfulAt: previousSync?.resourceLastSuccessfulAt ?? {
            playback: null,
            queue: null,
            devices: null,
          },
          nextCheckAt,
          nextRetryAt: previousSync?.nextRetryAt ?? null,
          consecutiveFailures: (previousSync?.consecutiveFailures ?? 0) + 1,
          staleResources: ["playback", "queue", "devices"],
        });
        setSyncError(errorMessage(error));
        return { delayMs };
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setDevicesLoading(false);
        }
      }
    })();

    requestInFlight.current = operation;
    void operation.then(
      () => {
        if (requestInFlight.current === operation) requestInFlight.current = null;
      },
      () => {
        if (requestInFlight.current === operation) requestInFlight.current = null;
      },
    );
    return operation;
  }, [commitSnapshot, commitSync]);

  const schedulePoll = useCallback((delayMs: number) => {
    if (pollTimer.current !== null) window.clearTimeout(pollTimer.current);
    pollTimer.current = null;
    if (document.visibilityState !== "visible") return;

    pollTimer.current = window.setTimeout(() => {
      pollTimer.current = null;
      void pollCycleRef.current();
    }, Math.max(0, delayMs));
  }, []);

  const runPollCycle = useCallback(async (showRefreshing = false, signal?: AbortSignal) => {
    if (showRefreshing) setRefreshing(true);
    try {
      const decision = await requestSnapshot(signal);
      if (!signal?.aborted) schedulePoll(decision.delayMs);
    } finally {
      if (showRefreshing && !signal?.aborted) setRefreshing(false);
    }
  }, [requestSnapshot, schedulePoll]);

  useEffect(() => {
    pollCycleRef.current = runPollCycle;
  }, [runPollCycle]);

  const refreshAll = useCallback(async () => {
    await runPollCycle(true);
  }, [runPollCycle]);

  const refreshQueue = refreshAll;

  useEffect(() => {
    if (consumeSpotifyConnectionResult()) {
      notify("success", "Spotify 已连接，可以开始播放了");
    }
  }, [notify]);

  useEffect(() => {
    const controller = new AbortController();
    if (document.visibilityState === "visible") {
      void pollCycleRef.current(false, controller.signal);
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void pollCycleRef.current(false, controller.signal);
      } else if (pollTimer.current !== null) {
        window.clearTimeout(pollTimer.current);
        pollTimer.current = null;
      }
    };
    const onOnline = () => {
      if (document.visibilityState === "visible") {
        void pollCycleRef.current(false, controller.signal);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);

    return () => {
      controller.abort();
      if (pollTimer.current !== null) window.clearTimeout(pollTimer.current);
      pollTimer.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    if (!sync || sync.status === "fresh") return;
    const timer = window.setInterval(() => setSyncNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [sync]);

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
    if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current);
    for (const timer of delayedRefreshes.current) window.clearTimeout(timer);
    delayedRefreshes.current.clear();
  }, []);

  const controlsDisabled = controlsAreStale(sync, syncNow);

  const runAction = useCallback(async (action: PlayerAction) => {
    if (controlsDisabled || busyActionRef.current) return;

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
      scheduleRefresh(() => void pollCycleRef.current(), 350);
    } catch (error) {
      commitPlayback(previousPlayback);
      commitQueue(previousQueue);
      notify("error", `操作失败，播放状态已恢复：${errorMessage(error)}`);
    } finally {
      busyActionRef.current = null;
      setBusyAction(null);
    }
  }, [commitPlayback, commitQueue, controlsDisabled, notify, scheduleRefresh]);

  const updateVolume = useCallback((volumePercent: number) => {
    const current = playbackRef.current;
    if (
      controlsDisabled
      || !current?.device
      || current.device.volumePercent === null
      || current.device.isRestricted
    ) return;

    const safeVolume = Math.min(100, Math.max(0, Math.round(volumePercent)));
    if (!volumePending.current) volumeRollback.current = current.device.volumePercent;
    volumePending.current = true;
    volumeRevision.current += 1;
    const revision = volumeRevision.current;

    commitPlayback({
      ...current,
      device: { ...current.device, volumePercent: safeVolume },
    });

    if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current);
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
  }, [commitPlayback, controlsDisabled, notify]);

  const selectDevice = useCallback(async (deviceId: string) => {
    if (controlsDisabled || !deviceId || busyDeviceRef.current) return;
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
      scheduleRefresh(() => void pollCycleRef.current(), 450);
    } catch (error) {
      commitSelectedDeviceId(previousId);
      commitDevices(previousDevices);
      notify("error", `设备切换失败，已恢复原选择：${errorMessage(error)}`);
    } finally {
      busyDeviceRef.current = null;
      setBusyDeviceId(null);
    }
  }, [commitDevices, commitSelectedDeviceId, controlsDisabled, notify, scheduleRefresh]);

  const nextScheduledAtMs = sync ? earliestScheduledAt(sync) : null;
  const secondsUntilRetry = nextScheduledAtMs !== null
    ? Math.max(0, Math.ceil((nextScheduledAtMs - syncNow) / 1_000))
    : null;

  return {
    authorized,
    playback,
    queue,
    devices,
    selectedDeviceId,
    sync,
    syncNow,
    secondsUntilRetry,
    controlsDisabled,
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
