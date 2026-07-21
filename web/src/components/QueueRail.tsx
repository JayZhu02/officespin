import { ListMusic, LoaderCircle, RefreshCw } from "lucide-react";
import { formatDuration, itemAlbum, itemArtist } from "../format";
import type { QueueItemView } from "../types";

interface QueueRailProps {
  authorized: boolean;
  items: QueueItemView[];
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}

export function QueueRail({ authorized, items, loading, refreshing, onRefresh }: QueueRailProps) {
  return (
    <aside className="queue-rail" aria-labelledby="queue-heading" aria-busy={loading || refreshing}>
      <div className="queue-header">
        <h2 id="queue-heading">接下来</h2>
        <div className="queue-header-tools">
          <span className="queue-count" aria-label={`队列中有 ${items.length} 首歌`}>
            {items.length.toString().padStart(2, "0")}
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
            const requestDetails = [
              item.requestedByName ? `由 ${item.requestedByName} 点` : null,
              item.estimatedWaitMs === null
                ? null
                : `约 ${Math.max(1, Math.ceil(item.estimatedWaitMs / 60_000))} 分钟后`,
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
              ? "在钉钉群发送“搜索+歌曲名”，选好序号后歌曲会出现在这里。"
              : "完成 Spotify 授权后，这里会显示接下来播放的歌曲。"}
          </p>
        </div>
      )}
    </aside>
  );
}
