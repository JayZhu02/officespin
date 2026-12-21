import {
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  LoaderCircle,
  MessageCircleMore,
  Monitor,
  RefreshCw,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { syncUiLabel, type SyncUiStatus } from "../sync-presentation";
import type { AppView, BotConnectionView, DeviceView } from "../types";

interface HeaderProps {
  activeView?: AppView;
  authorized?: boolean | null;
  devices?: DeviceView[];
  selectedDeviceId?: string | null;
  busyDeviceId?: string | null;
  devicesLoading?: boolean;
  syncStatus?: SyncUiStatus;
  bot?: BotConnectionView | null;
  deviceControlsDisabled?: boolean;
  onSelectDevice?: (deviceId: string) => void;
  onNavigate?: (view: AppView) => void;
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
  activeView = "player",
  authorized = null,
  devices = [],
  selectedDeviceId = null,
  busyDeviceId = null,
  devicesLoading = false,
  syncStatus = "waiting",
  bot = null,
  deviceControlsDisabled = false,
  onSelectDevice = () => undefined,
  onNavigate,
}: HeaderProps) {
  const selectedDevice = devices.find((device) => device.id === selectedDeviceId);
  const selectedDeviceOffline = Boolean(selectedDeviceId) && !selectedDevice;
  const hasSelectableDevice = devices.some((device) => device.id && !device.isRestricted);
  const statusText = authorized === null
    ? "正在连接"
    : authorized
      ? syncUiLabel(syncStatus)
      : "等待 Spotify 授权";
  const spotifyHealthy = authorized === true && (syncStatus === "fresh" || syncStatus === "recovered");
  const botHealthy = bot?.connected === true && !bot.reconnecting;
  const botPlatformName = bot?.platform === "feishu"
    ? "飞书"
    : bot?.platform === "wecom"
      ? "企业微信"
      : "钉钉";
  const botStatusText = bot === null
    ? "聊天平台未启动"
    : bot.reconnecting
      ? `${botPlatformName}重连中`
      : bot.connected
        ? `${botPlatformName}已连接`
        : `${botPlatformName}未连接`;
  const botDetails = [
    botStatusText,
    bot && bot.queuedMessages > 0 ? `积压 ${bot.queuedMessages}` : null,
    bot && bot.droppedMessages > 0 ? `丢弃 ${bot.droppedMessages}` : null,
  ].filter(Boolean).join(" · ");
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
  const interceptNavigation = (
    event: React.MouseEvent<HTMLAnchorElement>,
    view: AppView,
  ) => {
    if (!onNavigate || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(view);
  };

  return (
    <header className="app-header">
      <div className="header-left">
        <a
          className="brand"
          href="/"
          aria-label="办公唱机首页"
          onClick={(event) => interceptNavigation(event, "player")}
        >
          <span className="brand-mark" aria-hidden="true">
            <img src="/officespin-mark.svg" alt="" width="38" height="38" />
          </span>
          <span className="brand-copy">
            <strong>办公唱机</strong>
          </span>
        </a>

        <nav className="app-navigation" aria-label="主导航">
          <a
            href="/"
            aria-current={activeView === "player" ? "page" : undefined}
            onClick={(event) => interceptNavigation(event, "player")}
          >
            <SlidersHorizontal size={15} strokeWidth={1.8} aria-hidden="true" />
            播放台
          </a>
          <a
            href="/settings"
            aria-current={activeView === "settings" ? "page" : undefined}
            onClick={(event) => interceptNavigation(event, "settings")}
          >
            <Settings2 size={15} strokeWidth={1.8} aria-hidden="true" />
            设置
          </a>
        </nav>

        {activeView === "player" ? <div className="header-statuses">
          <div
            className={`connection-state ${spotifyHealthy ? "is-online" : ""} ${authorized && !spotifyHealthy ? "has-error" : ""}`}
            title={statusText}
          >
          {spotifyHealthy
            ? <CheckCircle2 size={17} aria-hidden="true" />
            : authorized
              ? <CircleAlert size={17} aria-hidden="true" />
              : <span className="connection-dot" aria-hidden="true" />}
            {statusText}
          </div>
          <div
            className={`bot-connection-state ${botHealthy ? "is-online" : "has-warning"}`}
            title={botDetails}
            aria-label={botDetails}
          >
            <MessageCircleMore size={16} strokeWidth={1.8} aria-hidden="true" />
            <span>{botStatusText}</span>
            {bot && bot.queuedMessages > 0 ? <strong>积压 {bot.queuedMessages}</strong> : null}
            {bot && bot.droppedMessages > 0 ? <strong>丢弃 {bot.droppedMessages}</strong> : null}
          </div>
        </div> : null}
      </div>

      {activeView === "player" ? <div className="header-tools">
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
                || deviceControlsDisabled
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
      </div> : (
        <div className="settings-header-note">
          <ShieldCheck size={15} aria-hidden="true" />
          本机管理
        </div>
      )}
    </header>
  );
}
