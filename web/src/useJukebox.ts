import { useCallback, useEffect, useRef, useState } from "react";
import { jukeboxApi } from "./api";
import type {
  BotConnectionView,
  DeviceView,
  PlaybackView,
  PlayerAction,
  SyncState,
  WebJukeboxSnapshot,
  WebQueueView,
} from "./types";
import {
  RECOVERED_HOLD_MS,
  resourceFreshness,
  type SyncUiStatus,
} from "./sync-presentation";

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

function emptyQueue(): WebQueueView {
  return {
    currentlyPlaying: null,
    items: [],
    estimatedAt: null,
    totalEstimatedWaitMs: null,
    totalItems: 0,
  };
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
  const timestamp = earliestScheduledAt(sync, now);
  if (timestamp === null) return null;
  return Math.max(250, timestamp - now);
}

function earliestScheduledAt(sync: SyncState, now: number): number | null {
  const candidates = [sync.nextCheckAt, sync.nextRetryAt]
    .filter((value): value is string => Boolean(value))
    .map((value) => Date.parse(value))
    .filter((timestamp) => Number.isFinite(timestamp) && timestamp > now);
  return candidates.length > 0 ? Math.min(...candidates) : null;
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
  const [queueView, setQueueView] = useState<WebQueueView>(() => emptyQueue());
  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);
  const [sync, setSync] = useState<SyncState | null>(null);
  const [syncUiStatus, setSyncUiStatus] = useState<SyncUiStatus>("probing");
  const [bot, setBot] = useState<BotConnectionView | null>(null);
  const [syncNow, setSyncNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<PlayerAction | null>(null);
  const [busyDeviceId, setBusyDeviceId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const playbackRef = useRef<PlaybackView | null>(null);
  const queueRef = useRef<WebQueueView>(emptyQueue());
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
  const syncUiStatusRef = useRef<SyncUiStatus>("probing");
  const hadSyncProblem = useRef(false);
  const recoveredTimer = useRef<number | null>(null);
  const pollCycleRef = useRef<(showRefreshing?: boolean, signal?: AbortSignal) => Promise<void>>(
    async () => undefined,
  );

  const commitPlayback = useCallback((value: PlaybackView | null) => {
    playbackRef.current = value;
    setPlayback(value);
  }, []);

  const commitQueue = useCallback((value: WebQueueView) => {
    queueRef.current = value;
    setQueueView(value);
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

  const commitSyncUiStatus = useCallback((value: SyncUiStatus) => {
    if (recoveredTimer.current !== null && value !== "recovered") {
      window.clearTimeout(recoveredTimer.current);
      recoveredTimer.current = null;
    }
    syncUiStatusRef.current = value;
    setSyncUiStatus(value);
  }, []);

  const showRecovered = useCallback(() => {
    if (recoveredTimer.current !== null) window.clearTimeout(recoveredTimer.current);
    syncUiStatusRef.current = "recovered";
    setSyncUiStatus("recovered");
    recoveredTimer.current = window.setTimeout(() => {
      recoveredTimer.current = null;
      syncUiStatusRef.current = "fresh";
      setSyncUiStatus("fresh");
    }, RECOVERED_HOLD_MS);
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

  const commitSnapshot = useCallback((snapshot: WebJukeboxSnapshot) => {
    setAuthorized(snapshot.authorized);
    commitSync(snapshot.sync);
    setSyncError(null);
    setBot(snapshot.bot);

    if (snapshot.sync.status === "fresh") {
      if (hadSyncProblem.current) {
        hadSyncProblem.current = false;
        showRecovered();
      } else if (syncUiStatusRef.current !== "recovered") {
        commitSyncUiStatus("fresh");
      }
    } else {
      hadSyncProblem.current = true;
      commitSyncUiStatus("waiting");
    }

    if (!snapshot.authorized) {
      commitSelectedDeviceId(null);
      commitPlayback(null);
      commitQueue(emptyQueue());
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

    if (
      !staleResources.has("queue")
      || snapshot.queue.items.length > 0
      || queueRef.current.items.length === 0
    ) {
      commitQueue(snapshot.queue);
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
  }, [
    commitDevices,
    commitPlayback,
    commitQueue,
    commitSelectedDeviceId,
    commitSync,
    commitSyncUiStatus,
    showRecovered,
  ]);

  const requestSnapshot = useCallback((signal?: AbortSignal): Promise<RefreshDecision> => {
    if (requestInFlight.current) return requestInFlight.current;

    const operation = (async (): Promise<RefreshDecision> => {
      try {
        if (hadSyncProblem.current || syncRef.current?.status !== "fresh") {
          commitSyncUiStatus("probing");
        }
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
        hadSyncProblem.current = true;
        commitSyncUiStatus("waiting");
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
  }, [commitSnapshot, commitSync, commitSyncUiStatus]);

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
    const timer = window.setInterval(() => setSyncNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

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
    if (recoveredTimer.current !== null) window.clearTimeout(recoveredTimer.current);
    for (const timer of delayedRefreshes.current) window.clearTimeout(timer);
    delayedRefreshes.current.clear();
  }, []);

  const freshness = resourceFreshness(sync, syncNow);
  const playbackControlsDisabled = freshness.playback.expired;
  const deviceControlsDisabled = freshness.devices.expired;
  const queueStale = freshness.queue.stale;
  const controlsDisabled = playbackControlsDisabled;

  const runAction = useCallback(async (action: PlayerAction) => {
    if (playbackControlsDisabled || busyActionRef.current) return;

    const previousPlayback = playbackRef.current;
    const previousQueue = queueRef.current;
    busyActionRef.current = action;
    setBusyAction(action);

    if (previousPlayback && (action === "play" || action === "pause")) {
      commitPlayback({ ...previousPlayback, isPlaying: action === "play" });
    } else if (previousPlayback && action === "next" && previousQueue.items[0]) {
      commitPlayback({
        ...previousPlayback,
        item: previousQueue.items[0],
        progressMs: 0,
      });
      commitQueue({
        ...previousQueue,
        items: previousQueue.items.slice(1),
        totalItems: Math.max(0, (previousQueue.totalItems ?? previousQueue.items.length) - 1),
      });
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
  }, [commitPlayback, commitQueue, playbackControlsDisabled, notify, scheduleRefresh]);

  const updateVolume = useCallback((volumePercent: number) => {
    const current = playbackRef.current;
    if (
      playbackControlsDisabled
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
  }, [commitPlayback, playbackControlsDisabled, notify]);

  const seek = useCallback(async (positionMs: number) => {
    const current = playbackRef.current;
    if (playbackControlsDisabled || !current?.item || current.item.durationMs <= 0) return;

    const safePosition = Math.min(current.item.durationMs, Math.max(0, Math.round(positionMs)));
    const previousPlayback = current;
    commitPlayback({ ...current, progressMs: safePosition });

    try {
      await jukeboxApi.seek(safePosition);
      scheduleRefresh(() => void pollCycleRef.current(), 400);
    } catch (error) {
      commitPlayback(previousPlayback);
      notify("error", `调整进度失败：${errorMessage(error)}`);
    }
  }, [commitPlayback, notify, playbackControlsDisabled, scheduleRefresh]);

  const selectDevice = useCallback(async (deviceId: string) => {
    if (deviceControlsDisabled || !deviceId || busyDeviceRef.current) return;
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
  }, [commitDevices, commitSelectedDeviceId, deviceControlsDisabled, notify, scheduleRefresh]);

  const nextScheduledAtMs = sync ? earliestScheduledAt(sync, syncNow) : null;
  const secondsUntilRetry = nextScheduledAtMs !== null
    ? Math.max(0, Math.ceil((nextScheduledAtMs - syncNow) / 1_000))
    : null;

  return {
    authorized,
    playback,
    queue: queueView.items,
    queueView,
    devices,
    selectedDeviceId,
    sync,
    syncUiStatus,
    syncNow,
    secondsUntilRetry,
    controlsDisabled,
    playbackControlsDisabled,
    deviceControlsDisabled,
    queueStale,
    bot,
    loading,
    devicesLoading,
    refreshing,
    syncError,
    busyAction,
    busyDeviceId,
    toast,
    notify,
    dismissToast,
    refreshAll,
    refreshQueue,
    runAction,
    updateVolume,
    seek,
    selectDevice,
  };
}
