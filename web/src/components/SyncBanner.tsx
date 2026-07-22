import { CheckCircle2, LoaderCircle, RefreshCw, WifiOff } from "lucide-react";
import { syncUiLabel, type SyncUiStatus } from "../sync-presentation";
import type { SyncStatus } from "../types";

interface SyncBannerProps {
  status: SyncUiStatus;
  serverStatus: SyncStatus | null;
  lastSuccessfulAt: string | null;
  secondsUntilRetry: number | null;
  playbackDisabled: boolean;
  deviceDisabled: boolean;
  queueStale: boolean;
  error: string | null;
  refreshing: boolean;
  onRefresh: () => void;
}

function lastSyncLabel(value: string | null): string {
  if (!value) return "尚未成功同步";
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return "尚未成功同步";
  return parsed.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function serverStatusLabel(status: SyncStatus | null): string | null {
  if (status === "rate_limited") return "Spotify 请求受限";
  if (status === "offline") return "Spotify 网络离线";
  if (status === "stale") return "部分数据暂时过期";
  return null;
}

export function SyncBanner({
  status,
  serverStatus,
  lastSuccessfulAt,
  secondsUntilRetry,
  playbackDisabled,
  deviceDisabled,
  queueStale,
  error,
  refreshing,
  onRefresh,
}: SyncBannerProps) {
  const label = syncUiLabel(status);
  const sourceLabel = serverStatusLabel(serverStatus);
  const staleLabels = [
    playbackDisabled ? "播放控制已暂停" : null,
    deviceDisabled ? "设备切换已暂停" : null,
    queueStale ? "队列可能过期" : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className={`sync-banner is-${status}`}>
      {status === "recovered"
        ? <CheckCircle2 size={18} strokeWidth={1.7} aria-hidden="true" />
        : status === "probing"
          ? <RefreshCw className="spin" size={18} strokeWidth={1.7} aria-hidden="true" />
          : <WifiOff size={18} strokeWidth={1.7} aria-hidden="true" />}
      <span className="sync-banner-copy" aria-live="off">
        <strong>{label}</strong>
        {sourceLabel ? <>{sourceLabel}<i aria-hidden="true">·</i></> : null}
        最后同步：{lastSyncLabel(lastSuccessfulAt)}
        {staleLabels ? <><i aria-hidden="true">·</i>{staleLabels}</> : null}
        {secondsUntilRetry !== null && status !== "recovered" ? (
          <><i aria-hidden="true">·</i>{secondsUntilRetry} 秒后重试</>
        ) : null}
        {error ? <small>{error}</small> : null}
      </span>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {label}
      </span>
      <button type="button" onClick={onRefresh} disabled={refreshing}>
        {refreshing
          ? <LoaderCircle className="spin" size={16} aria-hidden="true" />
          : <RefreshCw size={16} aria-hidden="true" />}
        重试
      </button>
    </div>
  );
}
