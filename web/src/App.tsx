import { LoaderCircle, RefreshCw, WifiOff } from "lucide-react";
import { Header } from "./components/Header";
import { NowPlaying } from "./components/NowPlaying";
import { QueueRail } from "./components/QueueRail";
import { Toast } from "./components/Toast";
import type { DeviceIssue, DeviceView, PlaybackView } from "./types";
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

export default function App() {
  const jukebox = useJukebox();
  const isAuthorized = jukebox.authorized === true;
  const syncStatusLabel = jukebox.sync?.status === "rate_limited"
    ? "Spotify 请求受限"
    : jukebox.sync?.status === "offline"
      ? "Spotify 网络离线"
      : jukebox.sync?.status === "stale"
        ? "数据暂时过期"
        : null;
  const syncProblem = syncStatusLabel ?? jukebox.syncError;
  const lastSuccessfulAt = jukebox.sync?.lastSuccessfulAt
    ? new Date(jukebox.sync.lastSuccessfulAt).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
    : "尚未成功同步";
  const deviceIssue = getDeviceIssue(
    isAuthorized,
    jukebox.devicesLoading,
    jukebox.devices,
    jukebox.selectedDeviceId,
    jukebox.playback,
  );

  return (
    <div className="app-shell">
      <Header
        authorized={jukebox.authorized}
        devices={jukebox.devices}
        selectedDeviceId={jukebox.selectedDeviceId}
        busyDeviceId={jukebox.busyDeviceId}
        devicesLoading={jukebox.devicesLoading}
        syncError={syncProblem}
        controlsDisabled={jukebox.controlsDisabled}
        onSelectDevice={(deviceId) => void jukebox.selectDevice(deviceId)}
      />

      {syncProblem ? (
        <div className="sync-banner" role="alert">
          <WifiOff size={18} strokeWidth={1.7} aria-hidden="true" />
          <span>
            <strong>{syncStatusLabel ?? "同步暂时中断"}</strong>
            最后同步：{lastSuccessfulAt}
            <i aria-hidden="true">·</i>
            当前状态：{jukebox.controlsDisabled ? "数据已过期，控制已暂停" : "保留最近数据"}
            {jukebox.secondsUntilRetry !== null ? (
              <><i aria-hidden="true">·</i> {jukebox.secondsUntilRetry} 秒后重试</>
            ) : null}
            {jukebox.syncError ? <small>{jukebox.syncError}</small> : null}
          </span>
          <button
            type="button"
            onClick={() => void jukebox.refreshAll()}
            disabled={jukebox.refreshing}
          >
            {jukebox.refreshing
              ? <LoaderCircle className="spin" size={16} aria-hidden="true" />
              : <RefreshCw size={16} aria-hidden="true" />}
            重试
          </button>
        </div>
      ) : null}

      <main className="workspace">
        <NowPlaying
          authorized={isAuthorized}
          loading={jukebox.loading}
          playback={jukebox.playback}
          deviceIssue={deviceIssue}
          busyAction={jukebox.busyAction}
          controlsDisabled={jukebox.controlsDisabled}
          onAction={(action) => void jukebox.runAction(action)}
          onVolume={jukebox.updateVolume}
        />
        <QueueRail
          authorized={isAuthorized}
          items={jukebox.queue}
          loading={jukebox.loading}
          refreshing={jukebox.refreshing}
          onRefresh={() => void jukebox.refreshQueue()}
        />
      </main>

      <Toast toast={jukebox.toast} onDismiss={jukebox.dismissToast} />
    </div>
  );
}
