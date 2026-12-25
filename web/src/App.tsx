import { AlertTriangle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { jukeboxApi } from "./api";
import { Header } from "./components/Header";
import { NowPlaying } from "./components/NowPlaying";
import { PanelErrorBoundary } from "./components/PanelErrorBoundary";
import { QueueRail } from "./components/QueueRail";
import { SettingsPage } from "./components/SettingsPage";
import { SyncBanner } from "./components/SyncBanner";
import { Toast } from "./components/Toast";
import type {
  AppView,
  DeviceIssue,
  DeviceView,
  PlaybackView,
  SearchTrackItemView,
} from "./types";
import { useJukebox } from "./useJukebox";

export function getDeviceIssue(
  authorized: boolean,
  devicesLoading: boolean,
  devices: DeviceView[],
  selectedDeviceId: string | null,
  playback: PlaybackView | null,
): DeviceIssue {
  if (!authorized || devicesLoading) return null;

  const listedDevice = selectedDeviceId
    ? devices.find((device) => device.id === selectedDeviceId)
    : devices.find((device) => device.isSelected || device.isActive);
  const playbackDevice = playback?.device?.id === selectedDeviceId || !selectedDeviceId
    ? playback?.device
    : null;
  const currentDevice = listedDevice ?? playbackDevice ?? null;

  if (selectedDeviceId && !currentDevice) return "offline";
  if (currentDevice?.isRestricted) return "restricted";
  if (!currentDevice && devices.length === 0) return "no-device";
  if (!currentDevice) return "select-device";
  return null;
}

export function resolveAppView(pathname: string): AppView {
  return pathname === "/settings" || pathname.startsWith("/settings/")
    ? "settings"
    : "player";
}

function PlayerPage({ onNavigate }: { onNavigate: (view: AppView) => void }) {
  const jukebox = useJukebox();
  const isAuthorized = jukebox.authorized === true;
  const hasResourceProblem = jukebox.playbackControlsDisabled
    || jukebox.deviceControlsDisabled
    || jukebox.queueStale;
  const displayedSyncStatus = jukebox.syncUiStatus === "fresh" && hasResourceProblem
    ? "waiting"
    : jukebox.syncUiStatus;
  const showSyncBanner = displayedSyncStatus !== "fresh" || Boolean(jukebox.syncError);
  const deviceIssue = getDeviceIssue(
    isAuthorized,
    jukebox.devicesLoading,
    jukebox.devices,
    jukebox.selectedDeviceId,
    jukebox.playback,
  );

  const handleSearchTracks = useCallback(async (query: string) => {
    const response = await jukeboxApi.searchTracks(query);
    return response.items;
  }, []);

  const handleAddToQueue = useCallback(async (
    track: Pick<SearchTrackItemView, "uri" | "name">,
    requestedByName?: string,
  ) => {
    const response = await jukeboxApi.addToQueue(track.uri, requestedByName);
    jukebox.notify("success", response.message);
    void jukebox.refreshQueue();
    return response;
  }, [jukebox]);

  const handleLoadHistory = useCallback(async () => {
    const response = await jukeboxApi.getHistory(25);
    return response.items;
  }, []);

  const handleLoadLeaderboard = useCallback(async (period: "all" | "30d" | "7d" | "today" = "all") => {
    return jukeboxApi.getLeaderboard(10, period);
  }, []);

  const handleRandomPick = useCallback(async (requestedByName?: string) => {
    const response = await jukeboxApi.queueRandom(requestedByName);
    jukebox.notify("success", response.message);
    void jukebox.refreshQueue();
    return response;
  }, [jukebox]);

  const handleQueuePlaylist = useCallback(async (query: string, requestedByName?: string) => {
    const response = await jukeboxApi.queuePlaylist(query, requestedByName);
    jukebox.notify("success", response.message);
    void jukebox.refreshQueue();
    return response;
  }, [jukebox]);

  const handleLoadLyrics = useCallback(async (
    trackName: string,
    artistName: string,
    durationMs: number,
    signal?: AbortSignal,
  ) => {
    return jukeboxApi.getLyrics(trackName, artistName, durationMs, signal);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isAuthorized || jukebox.playbackControlsDisabled || !jukebox.playback) return;
      const target = event.target as HTMLElement | null;
      if (
        target
        && (
          target.tagName === "INPUT"
          || target.tagName === "TEXTAREA"
          || target.tagName === "SELECT"
          || target.tagName === "BUTTON"
          || target.tagName === "A"
          || target.isContentEditable
        )
      ) {
        return;
      }
      if (event.shiftKey && event.code === "ArrowLeft" && jukebox.playback.item) {
        event.preventDefault();
        void jukebox.seek(Math.max(0, jukebox.playback.progressMs - 10_000));
        return;
      }
      if (event.shiftKey && event.code === "ArrowRight" && jukebox.playback.item) {
        event.preventDefault();
        void jukebox.seek(Math.min(jukebox.playback.item.durationMs, jukebox.playback.progressMs + 10_000));
        return;
      }
      if (event.code === "Space") {
        event.preventDefault();
        void jukebox.runAction(jukebox.playback.isPlaying ? "pause" : "play");
      } else if (event.code === "ArrowRight") {
        event.preventDefault();
        void jukebox.runAction("next");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isAuthorized, jukebox]);

  return (
    <div className="app-shell">
      <Header
        activeView="player"
        authorized={jukebox.authorized}
        devices={jukebox.devices}
        selectedDeviceId={jukebox.selectedDeviceId}
        busyDeviceId={jukebox.busyDeviceId}
        devicesLoading={jukebox.devicesLoading}
        syncStatus={displayedSyncStatus}
        bot={jukebox.bot}
        deviceControlsDisabled={jukebox.deviceControlsDisabled}
        onSelectDevice={(deviceId) => void jukebox.selectDevice(deviceId)}
        onNavigate={onNavigate}
      />

      {showSyncBanner ? (
        <SyncBanner
          status={displayedSyncStatus}
          serverStatus={jukebox.sync?.status ?? null}
          lastSuccessfulAt={jukebox.sync?.lastSuccessfulAt ?? null}
          secondsUntilRetry={jukebox.secondsUntilRetry}
          playbackDisabled={jukebox.playbackControlsDisabled}
          deviceDisabled={jukebox.deviceControlsDisabled}
          queueStale={jukebox.queueStale}
          error={jukebox.syncError}
          refreshing={jukebox.refreshing}
          onRefresh={() => void jukebox.refreshAll()}
        />
      ) : null}

      <main className="workspace">
        <NowPlaying
          authorized={isAuthorized}
          loading={jukebox.loading}
          playback={jukebox.playback}
          queue={jukebox.queue}
          deviceIssue={deviceIssue}
          busyAction={jukebox.busyAction}
          controlsDisabled={jukebox.playbackControlsDisabled}
          onAction={(action) => void jukebox.runAction(action)}
          onVolume={jukebox.updateVolume}
          onSeek={(positionMs) => void jukebox.seek(positionMs)}
          onLoadLyrics={handleLoadLyrics}
        />
        <PanelErrorBoundary
          resetKey={jukebox.sync?.resourceLastSuccessfulAt.queue ?? jukebox.queueView.estimatedAt}
          fallback={(
            <aside className="queue-rail queue-panel-error" aria-labelledby="queue-error-heading">
              <AlertTriangle size={30} strokeWidth={1.5} aria-hidden="true" />
              <h2 id="queue-error-heading">队列暂时无法显示</h2>
              <p>播放器仍可继续使用。刷新队列后会自动尝试恢复。</p>
              <button type="button" onClick={() => void jukebox.refreshQueue()}>
                <RefreshCw size={16} aria-hidden="true" />刷新队列
              </button>
            </aside>
          )}
        >
          <QueueRail
            authorized={isAuthorized}
            items={jukebox.queue}
            totalItems={jukebox.queueView.totalItems}
            estimatedAt={jukebox.queueView.estimatedAt}
            totalEstimatedWaitMs={jukebox.queueView.totalEstimatedWaitMs}
            now={jukebox.syncNow}
            isPlaying={jukebox.playback?.isPlaying ?? false}
            stale={jukebox.queueStale}
            loading={jukebox.loading}
            refreshing={jukebox.refreshing}
            onRefresh={() => void jukebox.refreshQueue()}
            onSearchTracks={handleSearchTracks}
            onAddToQueue={handleAddToQueue}
            onLoadHistory={handleLoadHistory}
            onLoadLeaderboard={handleLoadLeaderboard}
            onRandomPick={handleRandomPick}
            onQueuePlaylist={handleQueuePlaylist}
          />
        </PanelErrorBoundary>
      </main>

      <Toast toast={jukebox.toast} onDismiss={jukebox.dismissToast} />
    </div>
  );
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>(() => resolveAppView(window.location.pathname));

  useEffect(() => {
    const onPopState = () => setActiveView(resolveAppView(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigate = (view: AppView) => {
    const path = view === "settings" ? "/settings" : "/";
    if (window.location.pathname !== path) window.history.pushState(null, "", path);
    setActiveView(view);
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  if (activeView === "settings") {
    return (
      <div className="app-shell settings-app-shell">
        <Header activeView="settings" onNavigate={navigate} />
        <SettingsPage />
      </div>
    );
  }

  return <PlayerPage onNavigate={navigate} />;
}
