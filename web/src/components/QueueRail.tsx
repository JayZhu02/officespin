import { ListMusic, LoaderCircle, RefreshCw } from "lucide-react";
import { formatDuration, itemAlbum, itemArtist } from "../format";
import { remainingEstimateMs } from "../sync-presentation";
import type { QueueItemView } from "../types";

interface QueueRailProps {
  authorized: boolean;
  items: QueueItemView[];
  totalItems?: number;
  estimatedAt?: string | null;
  totalEstimatedWaitMs?: number | null;
  now?: number;
  isPlaying?: boolean;
  stale?: boolean;
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}

export function QueueRail({
  authorized,
  items,
  totalItems,
  estimatedAt = null,
  totalEstimatedWaitMs = null,
  now = Date.now(),
  isPlaying = false,
  stale = false,
  loading,
  refreshing,
  onRefresh,
}: QueueRailProps) {
  const displayedTotalItems = Math.max(items.length, totalItems ?? items.length);
  const remainingTotalMs = remainingEstimateMs(
    totalEstimatedWaitMs,
    estimatedAt,
    now,
    isPlaying,
  );
  const totalEtaMinutes = remainingTotalMs === null ? null : Math.ceil(remainingTotalMs / 60_000);

  return (
    <aside className="queue-rail" aria-labelledby="queue-heading" aria-busy={loading || refreshing}>
      <div className="queue-header">
        <div className="queue-heading-copy">
          <h2 id="queue-heading">接下来</h2>
          <p>
            共 {displayedTotalItems} 首
            {totalEtaMinutes === null ? null : <> · 约 {totalEtaMinutes} 分钟</>}
          </p>
        </div>
        <div className="queue-header-tools">
          <span className="queue-count" aria-label={`队列中共有 ${displayedTotalItems} 首歌`}>
            {displayedTotalItems.toString().padStart(2, "0")}
          </span>
          <button
            type="button"
            aria-label={refreshing ? "正在刷新播放队列" : "刷新播放队列"}
            title="刷新播放队列"
            disabled={refreshing}
            onClick={onRefresh}
          >
            {refreshing
              ? <LoaderCircle className="spin" size={19} strokeWidth={1.8} />
              : <RefreshCw size={19} strokeWidth={1.8} />}
          </button>
        </div>
      </div>

      {stale ? <p className="queue-stale-notice">队列数据可能已过期，正在等待同步。</p> : null}

      {loading ? (
        <div className="queue-list" aria-label="正在加载播放队列" role="status">
          {[0, 1, 2, 3].map((index) => (
            <div className="queue-skeleton" key={index}>
              <span />
              <div><i /><i /></div>
            </div>
          ))}
        </div>
      ) : items.length > 0 ? (
        <ol className="queue-list">
          {items.map((item, index) => {
            const secondary = [itemArtist(item), itemAlbum(item)].filter(Boolean).join(" · ");
            const remainingWaitMs = remainingEstimateMs(
              item.estimatedWaitMs,
              estimatedAt,
              now,
              isPlaying,
            );
            const requestDetails = [
              item.requestedByName ? `由 ${item.requestedByName} 点` : null,
              remainingWaitMs === null
                ? null
                : remainingWaitMs === 0
                  ? "即将播放"
                  : `约 ${Math.ceil(remainingWaitMs / 60_000)} 分钟后`,
            ].filter(Boolean).join(" · ");
            return (
              <li className="queue-item" key={`${item.uri}-${item.position}`}>
                <span className="queue-index">{item.position.toString().padStart(2, "0")}</span>
                <div className="queue-copy">
                  <strong>{item.name}</strong>
                  <span>{secondary}</span>
                  {requestDetails ? <span className="queue-request-meta">{requestDetails}</span> : null}
                </div>
                {index === 0 ? (
                  <span className="queue-playing-bars" aria-label="下一首"><i /><i /><i /></span>
                ) : null}
                <span className="queue-duration">{formatDuration(item.durationMs)}</span>
              </li>
            );
          })}
        </ol>
      ) : (
        <div className="queue-empty" role="status">
          <ListMusic size={34} strokeWidth={1.35} aria-hidden="true" />
          <strong>{authorized ? "队列还是空的" : "连接 Spotify 后查看队列"}</strong>
          <p>
            {authorized
              ? "在群里发送“点歌/搜歌 歌曲名”，选好曲目后歌曲会出现在这里。"
              : "完成 Spotify 授权后，这里会显示接下来播放的歌曲。"}
          </p>
        </div>
      )}
    </aside>
  );
}
