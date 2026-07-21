import {
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  LoaderCircle,
  Monitor,
  Music2,
  RefreshCw,
} from "lucide-react";
import type { DeviceView } from "../types";

interface HeaderProps {
  authorized: boolean | null;
  devices: DeviceView[];
  selectedDeviceId: string | null;
  busyDeviceId: string | null;
  devicesLoading: boolean;
  syncError: string | null;
  controlsDisabled: boolean;
  onSelectDevice: (deviceId: string) => void;
}

function deviceType(type: string): string {
  const labels: Record<string, string> = {
    computer: "电脑",
    smartphone: "手机",
    speaker: "音箱",
    tv: "电视",
    avr: "音响",
    castvideo: "投屏设备",
    automobile: "车载设备",
  };
  return labels[type.toLowerCase()] ?? type;
}

export function Header({
  authorized,
  devices,
  selectedDeviceId,
  busyDeviceId,
  devicesLoading,
  syncError,
  controlsDisabled,
  onSelectDevice,
}: HeaderProps) {
  const selectedDevice = devices.find((device) => device.id === selectedDeviceId);
  const selectedDeviceOffline = Boolean(selectedDeviceId) && !selectedDevice;
  const hasSelectableDevice = devices.some((device) => device.id && !device.isRestricted);
  const statusText = authorized === null
    ? "正在连接"
    : authorized
      ? syncError ? "同步暂时中断" : "Spotify 已连接"
      : "等待 Spotify 授权";
  const deviceHint = devicesLoading
    ? "正在查找设备"
    : selectedDeviceOffline
      ? "已选设备离线"
      : selectedDevice?.isRestricted
        ? "此设备限制远程控制"
        : selectedDevice
          ? `${deviceType(selectedDevice.type)}${selectedDevice.isActive ? " · 当前播放" : ""}`
          : devices.length === 0
            ? "没有可用设备"
            : "请选择播放设备";

  return (
    <header className="app-header">
      <div className="header-left">
        <a className="brand" href="/" aria-label="办公室点歌台首页">
          <span className="brand-mark" aria-hidden="true">
            <Music2 size={27} strokeWidth={2.2} />
          </span>
          <span className="brand-copy">
            <strong>办公室点歌台</strong>
          </span>
        </a>

        <div
          className={`connection-state ${authorized ? "is-online" : ""} ${syncError ? "has-error" : ""}`}
          title={syncError ?? undefined}
          role="status"
          aria-live="polite"
        >
          {authorized && !syncError
            ? <CheckCircle2 size={17} aria-hidden="true" />
            : syncError
              ? <CircleAlert size={17} aria-hidden="true" />
              : <span className="connection-dot" aria-hidden="true" />}
          {statusText}
        </div>
      </div>

      <div className="header-tools">
        <span className="device-label">播放设备</span>
        <label
          className={`device-picker ${selectedDeviceOffline ? "has-warning" : ""}`}
          aria-busy={Boolean(busyDeviceId) || devicesLoading}
        >
          <span className="device-picker-icon" aria-hidden="true">
            {busyDeviceId || devicesLoading
              ? <LoaderCircle className="spin" size={18} strokeWidth={1.8} />
              : <Monitor size={18} strokeWidth={1.8} />}
          </span>
          <span className="device-picker-copy">
            <select
              aria-label="选择 Spotify 播放设备"
              aria-describedby="device-picker-status"
              value={selectedDeviceId ?? ""}
              disabled={
                !authorized
                || controlsDisabled
                || devicesLoading
                || !hasSelectableDevice
                || Boolean(busyDeviceId)
              }
              onChange={(event) => onSelectDevice(event.target.value)}
            >
              <option value="" disabled>
                {devicesLoading ? "正在查找设备…" : devices.length === 0 ? "没有可用设备" : "选择设备"}
              </option>
              {selectedDeviceOffline && selectedDeviceId ? (
                <option value={selectedDeviceId} disabled>已选设备离线</option>
              ) : null}
              {devices.filter((device) => device.id).map((device) => (
                <option
                  key={device.id}
                  value={device.id ?? ""}
                  disabled={device.isRestricted}
                >
                  {device.name}{device.isRestricted ? " · 受限" : ""}
                </option>
              ))}
            </select>
            <small id="device-picker-status">{deviceHint}</small>
          </span>
          <ChevronDown className="select-chevron" size={16} strokeWidth={1.8} aria-hidden="true" />
        </label>

        <a
          className="reconnect-button"
          href="/auth/spotify"
          aria-label={authorized ? "重新连接 Spotify" : "连接 Spotify"}
          title={authorized ? "重新连接 Spotify" : "连接 Spotify"}
        >
          <RefreshCw size={19} strokeWidth={1.8} aria-hidden="true" />
          <span>{authorized ? "重新连接 Spotify" : "连接 Spotify"}</span>
        </a>
      </div>
    </header>
  );
}
