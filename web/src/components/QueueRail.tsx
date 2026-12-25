import {
  Check,
  Clock,
  Dices,
  ListMusic,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trophy,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { formatDuration, itemAlbum, itemArtist } from "../format";
import { remainingEstimateMs } from "../sync-presentation";
import type {
  LeaderboardPeriod,
  LeaderboardResponse,
  QueueAddResponse,
  QueueItemView,
  QueuePlaylistResponse,
  RequestHistoryItemView,
  SearchTrackItemView,
} from "../types";

type RailTab = "queue" | "search" | "history" | "leaderboard";

const LEADERBOARD_PERIOD_OPTIONS: ReadonlyArray<{ value: LeaderboardPeriod; label: string }> = [
  { value: "all", label: "总榜" },
  { value: "30d", label: "近 30 天" },
  { value: "7d", label: "近 7 天" },
  { value: "today", label: "今日" },
];

function formatLeaderboardSince(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return "";
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return "";
  const date = new Date(parsed);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function leaderboardPeriodLabel(period: LeaderboardPeriod): string {
  switch (period) {
    case "today":
      return "今日";
    case "7d":
      return "近 7 天";
    case "30d":
      return "近 30 天";
    case "all":
    default:
      return "持续累计";
  }
}

const MOOD_PRESET_CHIPS = [
  { label: "轻音乐", query: "轻音乐" },
  { label: "午休歌单", query: "午休歌单" },
  { label: "提神歌单", query: "提神歌单" },
  { label: "华语经典", query: "华语经典" },
] as const;

const REQUESTER_NAME_STORAGE_KEY = "officespin.webRequesterName";
const LEGACY_REQUESTER_NAME_STORAGE_KEY = "dingbeat.webRequesterName";

function readStoredRequesterName(): string {
  try {
    return window.localStorage.getItem(REQUESTER_NAME_STORAGE_KEY)
      ?? window.localStorage.getItem(LEGACY_REQUESTER_NAME_STORAGE_KEY)
      ?? "";
  } catch {
    return "";
  }
}

function writeStoredRequesterName(value: string): void {
  try {
    const trimmed = value.trim();
    if (trimmed) {
      window.localStorage.setItem(REQUESTER_NAME_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(REQUESTER_NAME_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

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
  onSearchTracks?: (query: string) => Promise<SearchTrackItemView[]>;
  onAddToQueue?: (
    track: Pick<SearchTrackItemView, "uri" | "name">,
    requestedByName?: string,
  ) => Promise<QueueAddResponse>;
  onLoadHistory?: () => Promise<RequestHistoryItemView[]>;
  onLoadLeaderboard?: (period?: LeaderboardPeriod) => Promise<LeaderboardResponse>;
  onRandomPick?: (requestedByName?: string) => Promise<QueueAddResponse>;
  onQueuePlaylist?: (query: string, requestedByName?: string) => Promise<QueuePlaylistResponse>;
}

function formatHistoryTime(isoTimestamp: string, now: number): string {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return "";
  const date = new Date(parsed);
  const current = new Date(now);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const sameDay =
    date.getFullYear() === current.getFullYear()
    && date.getMonth() === current.getMonth()
    && date.getDate() === current.getDate();
  if (sameDay) return `${hh}:${mm}`;
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return `${month}/${day} ${hh}:${mm}`;
}

function formatErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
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
  onSearchTracks,
  onAddToQueue,
  onLoadHistory,
  onLoadLeaderboard,
  onRandomPick,
  onQueuePlaylist,
}: QueueRailProps) {
  const [activeTab, setActiveTab] = useState<RailTab>("queue");
  const [searchQuery, setSearchQuery] = useState("");
  const [requesterName, setRequesterName] = useState<string>(() => readStoredRequesterName());
  const [searchResults, setSearchResults] = useState<SearchTrackItemView[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [addingUri, setAddingUri] = useState<string | null>(null);
  const [addedUris, setAddedUris] = useState<ReadonlySet<string>>(() => new Set());
  const [quickPickBusy, setQuickPickBusy] = useState<string | null>(null);
  const [quickPickError, setQuickPickError] = useState<string | null>(null);
  const [historyItems, setHistoryItems] = useState<RequestHistoryItemView[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [leaderboardPeriod, setLeaderboardPeriod] = useState<LeaderboardPeriod>("all");
  const [leaderboard, setLeaderboard] = useState<LeaderboardResponse | null>(null);
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!onSearchTracks || !authorized) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        event.key === "/"
        && (!target
          || (target.tagName !== "INPUT"
            && target.tagName !== "TEXTAREA"
            && target.tagName !== "SELECT"
            && !target.isContentEditable))
      ) {
        event.preventDefault();
        setActiveTab("search");
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [authorized, onSearchTracks]);

  const displayedTotalItems = Math.max(items.length, totalItems ?? items.length);
  const remainingTotalMs = remainingEstimateMs(
    totalEstimatedWaitMs,
    estimatedAt,
    now,
    isPlaying,
  );
  const totalEtaMinutes = remainingTotalMs === null ? null : Math.ceil(remainingTotalMs / 60_000);
  const showTabs = Boolean(onSearchTracks || onLoadHistory || onLoadLeaderboard);
  const hasQuickPicks = Boolean(authorized && (onRandomPick || onQueuePlaylist));

  const loadHistory = useCallback(async () => {
    if (!onLoadHistory) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const next = await onLoadHistory();
      setHistoryItems(next);
    } catch (error) {
      setHistoryError(formatErrorMessage(error, "点歌记录加载失败，请稍后重试。"));
    } finally {
      setHistoryLoading(false);
    }
  }, [onLoadHistory]);

  const loadLeaderboard = useCallback(async (period: LeaderboardPeriod = leaderboardPeriod) => {
    if (!onLoadLeaderboard) return;
    setLeaderboardLoading(true);
    setLeaderboardError(null);
    try {
      const next = await onLoadLeaderboard(period);
      setLeaderboard(next);
    } catch (error) {
      setLeaderboardError(formatErrorMessage(error, "点歌榜加载失败，请稍后重试。"));
    } finally {
      setLeaderboardLoading(false);
    }
  }, [leaderboardPeriod, onLoadLeaderboard]);

  const handleSelectLeaderboardPeriod = (period: LeaderboardPeriod) => {
    setLeaderboardPeriod(period);
    void loadLeaderboard(period);
  };

  const handleSelectTab = (tab: RailTab) => {
    setActiveTab(tab);
    if (tab === "history" && onLoadHistory && !historyLoading) {
      void loadHistory();
    } else if (tab === "leaderboard" && onLoadLeaderboard && !leaderboardLoading) {
      void loadLeaderboard();
    }
  };

  const handleSearchSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!onSearchTracks || !authorized) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchError("请输入歌名、歌手或歌曲链接。");
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const results = await onSearchTracks(trimmed);
      setSearchResults(results);
    } catch (error) {
      setSearchError(formatErrorMessage(error, "搜索失败，请稍后重试。"));
    } finally {
      setSearching(false);
    }
  };

  const handleRequesterNameChange = (value: string) => {
    setRequesterName(value);
    writeStoredRequesterName(value);
  };

  const handleAddTrack = async (
    track: Pick<SearchTrackItemView, "uri" | "name">,
    source: "search" | "history" | "leaderboard" = "search",
  ) => {
    if (!onAddToQueue || addingUri) return;
    setAddingUri(track.uri);
    if (source === "search") setSearchError(null);
    else if (source === "history") setHistoryError(null);
    else setLeaderboardError(null);
    try {
      const normalizedRequester = requesterName.trim() || undefined;
      await onAddToQueue(track, normalizedRequester);
      setAddedUris((previous) => {
        const next = new Set(previous);
        next.add(track.uri);
        return next;
      });
      if (historyItems !== null && onLoadHistory) {
        void loadHistory();
      }
      if (leaderboard !== null && onLoadLeaderboard) {
        void loadLeaderboard();
      }
    } catch (error) {
      const message = formatErrorMessage(error, "加入队列失败，请稍后重试。");
      if (source === "search") setSearchError(message);
      else if (source === "history") setHistoryError(message);
      else setLeaderboardError(message);
    } finally {
      setAddingUri(null);
    }
  };

  const handleRandomPick = async () => {
    if (!onRandomPick || quickPickBusy) return;
    setQuickPickBusy("random");
    setQuickPickError(null);
    setSearchError(null);
    try {
      const normalizedRequester = requesterName.trim() || undefined;
      await onRandomPick(normalizedRequester);
      if (historyItems !== null && onLoadHistory) void loadHistory();
      if (leaderboard !== null && onLoadLeaderboard) void loadLeaderboard();
    } catch (error) {
      setQuickPickError(formatErrorMessage(error, "随机点歌失败，请稍后重试。"));
    } finally {
      setQuickPickBusy(null);
    }
  };

  const handleMoodPreset = async (query: string) => {
    if (!onQueuePlaylist || quickPickBusy) return;
    setQuickPickBusy(query);
    setQuickPickError(null);
    setSearchError(null);
    try {
      const normalizedRequester = requesterName.trim() || undefined;
      await onQueuePlaylist(query, normalizedRequester);
      if (historyItems !== null && onLoadHistory) void loadHistory();
      if (leaderboard !== null && onLoadLeaderboard) void loadLeaderboard();
    } catch (error) {
      setQuickPickError(formatErrorMessage(error, "批量入队失败，请稍后重试。"));
    } finally {
      setQuickPickBusy(null);
    }
  };

  const handleHeaderRefresh = () => {
    if (activeTab === "history" && onLoadHistory) {
      void loadHistory();
      return;
    }
    if (activeTab === "leaderboard" && onLoadLeaderboard) {
      void loadLeaderboard();
      return;
    }
    onRefresh();
  };

  const headerTitle = activeTab === "search"
    ? "网页点歌"
    : activeTab === "history"
      ? "最近点歌"
      : activeTab === "leaderboard"
        ? "点歌榜"
        : "接下来";

  const leaderboardSince = leaderboardPeriod === "all"
    ? formatLeaderboardSince(leaderboard?.sinceAt)
    : "";
  const leaderboardPeriodText = leaderboardPeriodLabel(leaderboardPeriod);

  const headerSubtitle = activeTab === "search"
    ? "支持 Spotify、Apple Music、网易云、QQ、酷狗、酷我、B站、YouTube 链接与搜歌"
    : activeTab === "history"
      ? `最近 24 小时共 ${historyItems?.length ?? 0} 条记录`
      : activeTab === "leaderboard"
        ? `${leaderboardPeriodText}共点歌 ${leaderboard?.totalRequests ?? 0} 次${leaderboardSince ? ` · 自 ${leaderboardSince} 起` : ""}`
        : (
          <>
            共 {displayedTotalItems} 首
            {totalEtaMinutes === null ? null : <> · 约 {totalEtaMinutes} 分钟</>}
          </>
        );

  const isRefreshBusy = activeTab === "history"
    ? historyLoading
    : activeTab === "leaderboard"
      ? leaderboardLoading
      : refreshing;

  const renderQuickPickBar = () => {
    if (!hasQuickPicks) return null;
    return (
      <div className="queue-quick-picks" aria-label="快捷氛围点歌">
        {onRandomPick ? (
          <button
            type="button"
            className="queue-quick-chip is-accent"
            disabled={Boolean(quickPickBusy)}
            onClick={() => void handleRandomPick()}
          >
            {quickPickBusy === "random"
              ? <LoaderCircle className="spin" size={13} aria-hidden="true" />
              : <Dices size={13} aria-hidden="true" />}
            <span>随机一首</span>
          </button>
        ) : null}
        {onQueuePlaylist ? MOOD_PRESET_CHIPS.map((preset) => (
          <button
            key={preset.query}
            type="button"
            className="queue-quick-chip"
            disabled={Boolean(quickPickBusy)}
            onClick={() => void handleMoodPreset(preset.query)}
          >
            {quickPickBusy === preset.query
              ? <LoaderCircle className="spin" size={13} aria-hidden="true" />
              : <Sparkles size={13} aria-hidden="true" />}
            <span>{preset.label}</span>
          </button>
        )) : null}
      </div>
    );
  };

  return (
    <aside
      className="queue-rail"
      aria-labelledby="queue-heading"
      aria-busy={loading || refreshing || searching || historyLoading || leaderboardLoading}
    >
      <div className="queue-header">
        <div className="queue-heading-copy">
          <h2 id="queue-heading">{headerTitle}</h2>
          <p>{headerSubtitle}</p>
        </div>
        <div className="queue-header-tools">
          {activeTab === "queue" ? (
            <span className="queue-count" aria-label={`队列中共有 ${displayedTotalItems} 首歌`}>
              {displayedTotalItems.toString().padStart(2, "0")}
            </span>
          ) : null}
          {activeTab !== "search" ? (
            <button
              type="button"
              aria-label={
                activeTab === "history"
                  ? (historyLoading ? "正在刷新最近点歌" : "刷新最近点歌")
                  : activeTab === "leaderboard"
                    ? (leaderboardLoading ? "正在刷新点歌榜" : "刷新点歌榜")
                    : (refreshing ? "正在刷新播放队列" : "刷新播放队列")
              }
              title={
                activeTab === "history"
                  ? "刷新最近点歌"
                  : activeTab === "leaderboard"
                    ? "刷新点歌榜"
                    : "刷新播放队列"
              }
              disabled={isRefreshBusy}
              onClick={handleHeaderRefresh}
            >
              {isRefreshBusy
                ? <LoaderCircle className="spin" size={19} strokeWidth={1.8} />
                : <RefreshCw size={19} strokeWidth={1.8} />}
            </button>
          ) : null}
        </div>
      </div>

      {showTabs ? (
        <div className="queue-tabs" role="tablist" aria-label="队列与点歌视图">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "queue"}
            className={`queue-tab${activeTab === "queue" ? " is-active" : ""}`}
            onClick={() => handleSelectTab("queue")}
          >
            <ListMusic size={14} aria-hidden="true" />
            <span>队列</span>
          </button>
          {onSearchTracks ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "search"}
              className={`queue-tab${activeTab === "search" ? " is-active" : ""}`}
              onClick={() => handleSelectTab("search")}
            >
              <Search size={14} aria-hidden="true" />
              <span>搜歌点歌</span>
            </button>
          ) : null}
          {onLoadHistory ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "history"}
              className={`queue-tab${activeTab === "history" ? " is-active" : ""}`}
              onClick={() => handleSelectTab("history")}
            >
              <Clock size={14} aria-hidden="true" />
              <span>最近点歌</span>
            </button>
          ) : null}
          {onLoadLeaderboard ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "leaderboard"}
              className={`queue-tab${activeTab === "leaderboard" ? " is-active" : ""}`}
              onClick={() => handleSelectTab("leaderboard")}
            >
              <Trophy size={14} aria-hidden="true" />
              <span>点歌榜</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {activeTab === "queue" ? (
        <>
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
                  ? "在飞书群里 @机器人 发送歌名，或直接点按下方氛围歌单开播。"
                  : "完成 Spotify 授权后，这里会显示接下来播放的歌曲。"}
              </p>
              {quickPickError ? <p className="queue-search-error" role="alert">{quickPickError}</p> : null}
              {renderQuickPickBar()}
            </div>
          )}
        </>
      ) : null}

      {activeTab === "search" ? (
        <div className="queue-search-panel">
          {!authorized ? (
            <div className="queue-empty" role="status">
              <Search size={32} strokeWidth={1.35} aria-hidden="true" />
              <strong>连接 Spotify 后即可搜歌点歌</strong>
              <p>完成 Spotify 授权后，可以直接在这里搜索并加入公放队列。</p>
            </div>
          ) : (
            <>
              <form className="queue-search-form" onSubmit={(event) => void handleSearchSubmit(event)}>
                <input
                  ref={searchInputRef}
                  type="search"
                  className="queue-search-input"
                  aria-label="搜索歌曲"
                  placeholder="搜歌名/歌手，支持「网易云/Apple Music/酷狗 歌名」或链接（按 / 聚焦）"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && searchQuery) {
                      event.preventDefault();
                      setSearchQuery("");
                      setSearchError(null);
                    }
                  }}
                  disabled={searching}
                />
                <button
                  type="submit"
                  className="queue-search-submit"
                  disabled={searching || !searchQuery.trim()}
                >
                  {searching ? <LoaderCircle className="spin" size={16} /> : <Search size={16} />}
                  <span>{searching ? "搜索中" : "搜索"}</span>
                </button>
              </form>

              <label className="queue-requester-field">
                <span>点歌署名</span>
                <input
                  type="text"
                  maxLength={40}
                  aria-label="点歌署名"
                  placeholder="可选，留空显示「网页控制台」"
                  value={requesterName}
                  onChange={(event) => handleRequesterNameChange(event.target.value)}
                />
              </label>

              {renderQuickPickBar()}

              {searchError || quickPickError ? (
                <p className="queue-search-error" role="alert">{searchError ?? quickPickError}</p>
              ) : null}

              {searching ? (
                <div className="queue-list" aria-label="正在搜索歌曲" role="status">
                  {[0, 1, 2].map((index) => (
                    <div className="queue-skeleton" key={index}>
                      <span />
                      <div><i /><i /></div>
                    </div>
                  ))}
                </div>
              ) : searchResults === null ? (
                <div className="queue-empty" role="status">
                  <Search size={32} strokeWidth={1.35} aria-hidden="true" />
                  <strong>搜一首想听的歌</strong>
                  <p>输入歌名、歌手，或粘贴 Spotify / Apple Music / 网易云 / QQ / 酷狗 / 酷我 / B站 / YouTube 链接。</p>
                </div>
              ) : searchResults.length === 0 ? (
                <div className="queue-empty" role="status">
                  <Search size={32} strokeWidth={1.35} aria-hidden="true" />
                  <strong>没有找到匹配曲目</strong>
                  <p>试试补充歌手名、专辑名，或换一种关键词。</p>
                </div>
              ) : (
                <ol className="queue-list">
                  {searchResults.map((track) => {
                    const isAdding = addingUri === track.uri;
                    const isAdded = addedUris.has(track.uri);
                    const secondary = [track.artists, track.album].filter(Boolean).join(" · ");
                    return (
                      <li
                        className={`queue-search-item${track.imageUrl ? " has-cover" : ""}`}
                        key={track.uri}
                      >
                        {track.imageUrl ? (
                          <img
                            className="queue-search-cover"
                            src={track.imageUrl}
                            alt=""
                            loading="lazy"
                          />
                        ) : null}
                        <div className="queue-copy">
                          <strong>{track.name}</strong>
                          <span>{secondary}</span>
                          <span className="queue-search-meta">
                            {formatDuration(track.durationMs)}
                            {track.sourceLabel ? (
                              <em className="queue-source-badge">{track.sourceLabel}</em>
                            ) : null}
                          </span>
                        </div>
                        {onAddToQueue ? (
                          <button
                            type="button"
                            className={`queue-add-button${isAdded ? " is-added" : ""}`}
                            disabled={Boolean(addingUri)}
                            aria-label={`将 ${track.name} 加入队列`}
                            onClick={() => void handleAddTrack(track, "search")}
                          >
                            {isAdding ? (
                              <LoaderCircle className="spin" size={14} aria-hidden="true" />
                            ) : isAdded ? (
                              <Check size={14} aria-hidden="true" />
                            ) : (
                              <Plus size={14} aria-hidden="true" />
                            )}
                            <span>{isAdding ? "加入中" : isAdded ? "已入队" : "加入队列"}</span>
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              )}
            </>
          )}
        </div>
      ) : null}

      {activeTab === "history" ? (
        <div className="queue-history-panel">
          {historyError ? <p className="queue-search-error" role="alert">{historyError}</p> : null}

          {historyLoading && historyItems === null ? (
            <div className="queue-list" aria-label="正在加载最近点歌" role="status">
              {[0, 1, 2, 3].map((index) => (
                <div className="queue-skeleton" key={index}>
                  <span />
                  <div><i /><i /></div>
                </div>
              ))}
            </div>
          ) : historyItems && historyItems.length > 0 ? (
            <ol className="queue-list">
              {historyItems.map((entry, index) => {
                const isAdding = addingUri === entry.trackUri;
                const isAdded = addedUris.has(entry.trackUri);
                const metaParts = [
                  entry.requestedByName ? `由 ${entry.requestedByName} 点` : "点歌记录",
                  formatHistoryTime(entry.requestedAt, now),
                ].filter(Boolean).join(" · ");
                return (
                  <li className="queue-history-item" key={`${entry.trackUri}-${entry.requestedAt}-${index}`}>
                    <span className="queue-index">{String(index + 1).padStart(2, "0")}</span>
                    <div className="queue-copy">
                      <strong>{entry.trackName}</strong>
                      <span>{entry.artists || "未知歌手"}</span>
                      <span className="queue-request-meta">{metaParts}</span>
                    </div>
                    {authorized && onAddToQueue ? (
                      <button
                        type="button"
                        className={`queue-add-button${isAdded ? " is-added" : ""}`}
                        disabled={Boolean(addingUri)}
                        aria-label={`再次点播 ${entry.trackName}`}
                        onClick={() =>
                          void handleAddTrack({ uri: entry.trackUri, name: entry.trackName }, "history")}
                      >
                        {isAdding ? (
                          <LoaderCircle className="spin" size={14} aria-hidden="true" />
                        ) : isAdded ? (
                          <Check size={14} aria-hidden="true" />
                        ) : (
                          <Plus size={14} aria-hidden="true" />
                        )}
                        <span>{isAdding ? "加入中" : isAdded ? "已入队" : "再点"}</span>
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className="queue-empty" role="status">
              <Clock size={32} strokeWidth={1.35} aria-hidden="true" />
              <strong>暂无最近点歌记录</strong>
              <p>大家在飞书群或网页点歌后，最近 24 小时的记录会展示在这里。</p>
            </div>
          )}
        </div>
      ) : null}

      {activeTab === "leaderboard" ? (
        <div className="queue-leaderboard-panel">
          <div className="queue-period-pills" role="group" aria-label="点歌榜时间范围">
            {LEADERBOARD_PERIOD_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`queue-period-pill${leaderboardPeriod === option.value ? " is-active" : ""}`}
                aria-pressed={leaderboardPeriod === option.value}
                disabled={leaderboardLoading && leaderboardPeriod === option.value}
                onClick={() => handleSelectLeaderboardPeriod(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          {leaderboardError ? <p className="queue-search-error" role="alert">{leaderboardError}</p> : null}

          {leaderboardLoading && leaderboard === null ? (
            <div className="queue-list" aria-label="正在加载点歌榜" role="status">
              {[0, 1, 2, 3].map((index) => (
                <div className="queue-skeleton" key={index}>
                  <span />
                  <div><i /><i /></div>
                </div>
              ))}
            </div>
          ) : leaderboard && leaderboard.topTracks.length > 0 ? (
            <>
              {leaderboard.topRequesters.length > 0 ? (
                <div className="queue-requester-chips" aria-label="点歌达人">
                  {leaderboard.topRequesters.slice(0, 5).map((entry, idx) => (
                    <span className="queue-requester-chip" key={`${entry.requestedByName}-${idx}`}>
                      <strong>#{idx + 1}</strong> {entry.requestedByName} · {entry.count} 首
                    </span>
                  ))}
                </div>
              ) : null}
              <ol className="queue-list">
                {leaderboard.topTracks.map((entry, index) => {
                  const isAdding = addingUri === entry.trackUri;
                  const isAdded = addedUris.has(entry.trackUri);
                  return (
                    <li className="queue-history-item" key={`${entry.trackUri}-${index}`}>
                      <span className="queue-index">{String(index + 1).padStart(2, "0")}</span>
                      <div className="queue-copy">
                        <strong>{entry.trackName}</strong>
                        <span>{entry.artists || "未知歌手"}</span>
                        <span className="queue-request-meta">被点播 {entry.count} 次</span>
                      </div>
                      {authorized && onAddToQueue ? (
                        <button
                          type="button"
                          className={`queue-add-button${isAdded ? " is-added" : ""}`}
                          disabled={Boolean(addingUri)}
                          aria-label={`再次点播热歌 ${entry.trackName}`}
                          onClick={() =>
                            void handleAddTrack({ uri: entry.trackUri, name: entry.trackName }, "leaderboard")}
                        >
                          {isAdding ? (
                            <LoaderCircle className="spin" size={14} aria-hidden="true" />
                          ) : isAdded ? (
                            <Check size={14} aria-hidden="true" />
                          ) : (
                            <Plus size={14} aria-hidden="true" />
                          )}
                          <span>{isAdding ? "加入中" : isAdded ? "已入队" : "再点"}</span>
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </>
          ) : (
            <div className="queue-empty" role="status">
              <Trophy size={32} strokeWidth={1.35} aria-hidden="true" />
              <strong>暂无{leaderboardPeriodText}点歌榜数据</strong>
              <p>大家开始点歌后，所有点歌记录会持续累计，最受欢迎的歌曲和点歌达人会自动统计在这里。</p>
            </div>
          )}
        </div>
      ) : null}
    </aside>
  );
}
