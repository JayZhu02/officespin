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
        syncError={jukebox.syncError}
        onSelectDevice={(deviceId) => void jukebox.selectDevice(deviceId)}
      />

      {jukebox.syncError ? (
        <div className="sync-banner" role="alert">
          <WifiOff size={18} strokeWidth={1.7} aria-hidden="true" />
          <span><strong>同步暂时中断</strong>{jukebox.syncError}</span>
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
