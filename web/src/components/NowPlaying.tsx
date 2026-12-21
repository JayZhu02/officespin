import {
  AlertTriangle,
  AlignLeft,
  Disc3,
  ExternalLink,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Music2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  UserRound,
} from "lucide-react";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { formatDuration, itemAlbum, itemArtist, itemArtwork } from "../format";
import type {
  DeviceIssue,
  LyricsResponse,
  PlaybackView,
  PlayerAction,
  QueueItemView,
} from "../types";

interface NowPlayingProps {
  authorized: boolean;
  loading: boolean;
  playback: PlaybackView | null;
  queue?: QueueItemView[];
  deviceIssue: DeviceIssue;
  busyAction: PlayerAction | null;
  controlsDisabled: boolean;
  onAction: (action: PlayerAction) => void;
  onVolume: (volume: number) => void;
  onSeek?: (positionMs: number) => void;
  onLoadLyrics?: (
    trackName: string,
    artistName: string,
    durationMs: number,
    signal?: AbortSignal,
  ) => Promise<LyricsResponse>;
}

const DEVICE_MESSAGES: Record<Exclude<DeviceIssue, null>, { title: string; detail: string }> = {
  "no-device": {
    title: "没有可用的播放设备",
    detail: "请先在一台设备上打开 Spotify 并播放任意内容。",
  },
  "select-device": {
    title: "请选择播放设备",
    detail: "从页面顶部的设备列表中选择办公室扬声器。",
  },
  offline: {
    title: "已选设备当前离线",
    detail: "让该设备重新打开 Spotify，或从页面顶部切换设备。",
  },
  restricted: {
    title: "此设备限制远程控制",
    detail: "请切换到另一台 Spotify Connect 设备后重试。",
  },
};

function VolumeIcon({ volume }: { volume: number }) {
  if (volume === 0) return <VolumeX size={19} strokeWidth={1.8} />;
  if (volume < 50) return <Volume1 size={19} strokeWidth={1.8} />;
  return <Volume2 size={19} strokeWidth={1.8} />;
}

function safeSpotifyTrackUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return trimmed.startsWith("https://open.spotify.com/") ? trimmed : null;
}

function findActiveLyricIndex(lines: readonly { timeMs: number }[], progressMs: number): number {
  let active = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.timeMs <= progressMs + 350) {
      active = i;
    } else {
      break;
    }
  }
  return active;
}

export function NowPlaying({
  authorized,
  loading,
  playback,
  queue = [],
  deviceIssue,
  busyAction,
  controlsDisabled,
  onAction,
  onVolume,
  onSeek,
  onLoadLyrics,
}: NowPlayingProps) {
  const item = playback?.item ?? null;
  const artwork = itemArtwork(item);
  const duration = item?.durationMs ?? 0;
  const baseProgress = Math.min(playback?.progressMs ?? 0, duration);
  const isPlaying = playback?.isPlaying ?? false;
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [kioskMode, setKioskMode] = useState(false);
  const [lyrics, setLyrics] = useState<LyricsResponse | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [liveOffsetMs, setLiveOffsetMs] = useState(0);
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setLiveOffsetMs(0);
    if (!isPlaying || duration <= 0) return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setLiveOffsetMs(Date.now() - startedAt);
    }, 250);
    return () => window.clearInterval(timer);
  }, [baseProgress, duration, isPlaying, item?.uri]);

  const progress = Math.min(duration, baseProgress + (isPlaying ? liveOffsetMs : 0));
  const progressPercent = duration > 0 ? (progress / duration) * 100 : 0;

  useEffect(() => {
    if (!kioskMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setKioskMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [kioskMode]);

  const trackKey = item?.uri ?? "";
  const trackName = item?.name ?? "";
  const artistName = item ? itemArtist(item) : "";
  const wantsLyrics = Boolean(onLoadLyrics && item && (lyricsOpen || kioskMode));

  useEffect(() => {
    if (!trackKey) {
      setLyrics(null);
      return;
    }
    if (!wantsLyrics || !onLoadLyrics) return;
    const controller = new AbortController();
    setLyricsLoading(true);
    void onLoadLyrics(trackName, artistName, duration, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setLyrics(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLyrics({ found: false, synced: false, lines: [], plainLyrics: null, source: null });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLyricsLoading(false);
      });
    return () => controller.abort();
  }, [artistName, duration, onLoadLyrics, trackKey, trackName, wantsLyrics]);

  const activeLyricIndex = useMemo(
    () => (lyrics?.synced ? findActiveLyricIndex(lyrics.lines, progress) : -1),
    [lyrics, progress],
  );

  useEffect(() => {
    if (activeLyricIndex < 0) return;
    activeLyricRef.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [activeLyricIndex, kioskMode, lyricsOpen]);

  const rawVolume = playback?.device?.volumePercent;
  const volume = rawVolume ?? 0;
  const volumeSupported = rawVolume !== null && rawVolume !== undefined && !playback?.device?.isRestricted;
  const volumeDisabled = controlsDisabled
    || !authorized
    || !playback?.device
    || !volumeSupported
    || deviceIssue !== null;
  const lastAudibleVolumeRef = useRef(50);
  useEffect(() => {
    if (volume > 0) lastAudibleVolumeRef.current = volume;
  }, [volume]);
  const handleToggleMute = () => {
    if (volumeDisabled) return;
    if (volume > 0) {
      lastAudibleVolumeRef.current = volume;
      onVolume(0);
    } else {
      onVolume(lastAudibleVolumeRef.current > 0 ? lastAudibleVolumeRef.current : 50);
    }
  };
  const spotifyTrackUrl = safeSpotifyTrackUrl(item?.externalUrl);
  const transportDisabled = controlsDisabled
    || !authorized
    || !item
    || deviceIssue !== null
    || Boolean(busyAction);
  const canSeek = Boolean(onSeek && !transportDisabled && duration > 0);
  const deviceMessage = deviceIssue ? DEVICE_MESSAGES[deviceIssue] : null;

  return (
    <section className="player-stage" aria-label="音乐播放器" aria-busy={loading}>
      <div className={`artwork-frame ${isPlaying ? "is-playing" : ""}`}>
        {artwork ? (
          <img src={artwork} alt={`${item?.name ?? "当前歌曲"}的封面`} />
        ) : (
          <div className="artwork-empty" aria-hidden="true">
            {loading
              ? <LoaderCircle className="spin" size={54} strokeWidth={1.2} />
              : <Music2 size={64} strokeWidth={1.25} />}
          </div>
        )}
        {isPlaying ? (
          <span className="playing-indicator" aria-label="正在播放"><i /><i /><i /></span>
        ) : null}
      </div>

      <div className="track-console">
        <div className="track-copy">
          <div className="track-label-row">
            <p className="section-label">{loading ? "正在同步" : item ? "正在播放" : "播放器待命"}</p>
            {item ? (
              <div className="stage-mode-actions">
                {onLoadLyrics ? (
                  <button
                    type="button"
                    className={`stage-pill-button${lyricsOpen ? " is-active" : ""}`}
                    aria-pressed={lyricsOpen}
                    onClick={() => setLyricsOpen((current) => !current)}
                  >
                    <AlignLeft size={13} strokeWidth={1.8} aria-hidden="true" />
                    <span>歌词</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="stage-pill-button"
                  aria-label="进入大屏模式"
                  onClick={() => setKioskMode(true)}
                >
                  <Maximize2 size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>大屏模式</span>
                </button>
              </div>
            ) : null}
          </div>
          <h1>{item?.name ?? (loading ? "载入播放器…" : authorized ? "等待播放" : "连接 Spotify 后开始")}</h1>
          <p className="track-artist">
            {item ? <UserRound size={23} strokeWidth={1.55} aria-hidden="true" /> : null}
            <span>
              {item
                ? itemArtist(item)
                : loading
                  ? "正在读取 Spotify Connect 状态。"
                  : authorized
                    ? "在群里点一首歌，队列会自动同步到这里。"
                    : "完成一次授权，即可控制办公室的播放设备。"}
            </span>
          </p>
          {item && itemAlbum(item) ? (
            <p className="track-album">
              <Disc3 size={23} strokeWidth={1.55} aria-hidden="true" />
              <span>{itemAlbum(item)}</span>
            </p>
          ) : null}
          {item && (playback?.requestedByName || spotifyTrackUrl) ? (
            <div className="track-meta-row">
              {playback?.requestedByName ? (
                <p className="track-requester">由 {playback.requestedByName} 点播</p>
              ) : null}
              {spotifyTrackUrl ? (
                <a
                  className="track-spotify-link"
                  href={spotifyTrackUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>在 Spotify 打开</span>
                </a>
              ) : null}
            </div>
          ) : null}

          {item && lyricsOpen ? (
            <div className="inline-lyrics-box" aria-label="同步歌词">
              {lyricsLoading ? (
                <p className="lyrics-empty">正在加载歌词…</p>
              ) : lyrics?.synced && lyrics.lines.length > 0 ? (
                <div className="lyrics-scroll">
                  {lyrics.lines.map((line, index) => (
                    <button
                      key={`${line.timeMs}-${index}`}
                      type="button"
                      ref={index === activeLyricIndex ? activeLyricRef : null}
                      className={`lyrics-line${index === activeLyricIndex ? " is-active" : ""}${canSeek ? " is-seekable" : ""}`}
                      disabled={!canSeek}
                      title={canSeek ? `跳转到 ${formatDuration(line.timeMs)}` : undefined}
                      onClick={() => onSeek?.(line.timeMs)}
                    >
                      {line.text}
                    </button>
                  ))}
                </div>
              ) : lyrics?.plainLyrics ? (
                <div className="lyrics-scroll">
                  <p className="lyrics-plain">{lyrics.plainLyrics}</p>
                </div>
              ) : (
                <p className="lyrics-empty">暂未找到该曲目的公开歌词</p>
              )}
            </div>
          ) : null}

          {!loading && authorized && deviceMessage ? (
            <div className="device-notice" role="status">
              <AlertTriangle size={18} strokeWidth={1.7} aria-hidden="true" />
              <span><strong>{deviceMessage.title}</strong>{deviceMessage.detail}</span>
            </div>
          ) : null}
        </div>

        {!loading && !authorized ? (
          <a className="authorize-button" href="/auth/spotify">
            <Play size={17} fill="currentColor" strokeWidth={1.8} aria-hidden="true" />
            连接 Spotify
          </a>
        ) : null}

        <div className="transport" aria-label="播放控制">
          {busyAction ? <p className="sr-only" role="status">正在执行播放操作</p> : null}
          <div className="progress-block">
            <div
              className={`progress-track${canSeek ? " is-seekable" : ""}`}
              role="progressbar"
              aria-label="播放进度"
              aria-valuemin={0}
              aria-valuemax={duration}
              aria-valuenow={progress}
              aria-valuetext={`${formatDuration(progress)} / ${formatDuration(duration)}`}
            >
              {duration > 0 ? <span style={{ width: `${progressPercent}%` }} /> : null}
              {canSeek ? (
                <input
                  type="range"
                  className="progress-seek-input"
                  min={0}
                  max={duration}
                  step={1000}
                  value={Math.round(progress)}
                  aria-label="调整播放进度"
                  onChange={(event) => onSeek?.(Number(event.target.value))}
                />
              ) : null}
            </div>
            <div className="progress-time" aria-hidden="true">
              <span>{formatDuration(progress)}</span>
              <span>{formatDuration(duration)}</span>
            </div>
          </div>

          <div className="transport-row">
            <div className="transport-buttons">
              <button
                className="transport-button"
                type="button"
                aria-label="上一首"
                title="上一首"
                disabled={transportDisabled}
                onClick={() => onAction("previous")}
              >
                {busyAction === "previous"
                  ? <LoaderCircle className="spin" size={28} />
                  : <SkipBack size={32} fill="currentColor" strokeWidth={1.35} />}
              </button>
              <button
                className="play-button"
                type="button"
                aria-label={isPlaying ? "暂停" : "播放"}
                title={isPlaying ? "暂停" : "播放"}
                disabled={transportDisabled}
                onClick={() => onAction(isPlaying ? "pause" : "play")}
              >
                {busyAction === "play" || busyAction === "pause"
                  ? <LoaderCircle className="spin" size={36} strokeWidth={1.8} />
                  : isPlaying
                    ? <Pause size={38} fill="currentColor" strokeWidth={1.35} />
                    : <Play className="play-icon" size={38} fill="currentColor" strokeWidth={1.35} />}
              </button>
              <button
                className="transport-button"
                type="button"
                aria-label="下一首"
                title="下一首"
                disabled={transportDisabled}
                onClick={() => onAction("next")}
              >
                {busyAction === "next"
                  ? <LoaderCircle className="spin" size={28} />
                  : <SkipForward size={32} fill="currentColor" strokeWidth={1.35} />}
              </button>
            </div>

            <div className="volume-control">
              <button
                type="button"
                className="volume-mute-button"
                aria-label={volume === 0 ? "取消静音" : "静音"}
                title={volume === 0 ? "取消静音" : "静音"}
                disabled={volumeDisabled}
                onClick={handleToggleMute}
              >
                <VolumeIcon volume={volume} />
              </button>
              <span className="volume-slider">
                <span className="volume-fill" style={{ width: `${volume}%` } as CSSProperties} aria-hidden="true" />
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={volume}
                  disabled={volumeDisabled}
                  aria-label={`音量 ${volume}%`}
                  onChange={(event) => onVolume(Number(event.target.value))}
                />
              </span>
              <output>{volumeSupported ? `${volume}%` : "—"}</output>
            </div>
            {authorized ? (
              <p className="player-shortcuts-hint" aria-hidden="true">
                <span>快捷键</span>
                <kbd>Space</kbd> 播放/暂停
                <kbd>→</kbd> 切歌
                <kbd>/</kbd> 搜歌
              </p>
            ) : null}
          </div>
        </div>
      </div>

      {kioskMode && item ? (
        <div className="kiosk-overlay" role="dialog" aria-modal="true" aria-label="大屏公放展示模式">
          {artwork ? (
            <div
              className="kiosk-backdrop"
              style={{ backgroundImage: `url(${artwork})` }}
              aria-hidden="true"
            />
          ) : null}
          <div className="kiosk-shell">
            <header className="kiosk-topbar">
              <div className="kiosk-brand">
                <img src="/officespin-mark.svg" alt="" width="28" height="28" />
                <span>办公唱机 · 大屏模式</span>
              </div>
              <button
                type="button"
                className="kiosk-exit-button"
                aria-label="退出大屏模式"
                onClick={() => setKioskMode(false)}
              >
                <Minimize2 size={15} aria-hidden="true" />
                <span>退出大屏（Esc）</span>
              </button>
            </header>

            <div className="kiosk-main">
              <div className="kiosk-visual">
                <div className="kiosk-artwork">
                  {artwork ? (
                    <img src={artwork} alt={`${item.name}的封面`} />
                  ) : (
                    <div className="artwork-empty" aria-hidden="true">
                      <Music2 size={72} strokeWidth={1.2} />
                    </div>
                  )}
                </div>
                <div className="kiosk-track-info">
                  <h2>{item.name}</h2>
                  <p>{itemArtist(item)}{itemAlbum(item) ? ` · ${itemAlbum(item)}` : ""}</p>
                  {playback?.requestedByName ? (
                    <span className="kiosk-requester">由 {playback.requestedByName} 点播</span>
                  ) : null}
                </div>
              </div>

              <div className="kiosk-lyrics-panel" aria-label="大屏同步歌词">
                {lyricsLoading ? (
                  <p className="lyrics-empty">正在匹配同步歌词…</p>
                ) : lyrics?.synced && lyrics.lines.length > 0 ? (
                  <div className="kiosk-lyrics-scroll">
                    {lyrics.lines.map((line, index) => (
                      <button
                        key={`k-${line.timeMs}-${index}`}
                        type="button"
                        ref={index === activeLyricIndex ? activeLyricRef : null}
                        className={`kiosk-lyric-line${index === activeLyricIndex ? " is-active" : ""}${canSeek ? " is-seekable" : ""}`}
                        disabled={!canSeek}
                        title={canSeek ? `跳转到 ${formatDuration(line.timeMs)}` : undefined}
                        onClick={() => onSeek?.(line.timeMs)}
                      >
                        {line.text}
                      </button>
                    ))}
                  </div>
                ) : lyrics?.plainLyrics ? (
                  <div className="kiosk-lyrics-scroll">
                    <p className="lyrics-plain">{lyrics.plainLyrics}</p>
                  </div>
                ) : (
                  <div className="kiosk-lyrics-placeholder">
                    <Music2 size={42} strokeWidth={1.25} aria-hidden="true" />
                    <p>纯音乐或暂未收录公开歌词</p>
                  </div>
                )}
              </div>
            </div>

            <footer className="kiosk-footer">
              <div className="kiosk-progress">
                <div className={`progress-track${canSeek ? " is-seekable" : ""}`}>
                  {duration > 0 ? <span style={{ width: `${progressPercent}%` }} /> : null}
                  {canSeek ? (
                    <input
                      type="range"
                      className="progress-seek-input"
                      min={0}
                      max={duration}
                      step={1000}
                      value={Math.round(progress)}
                      aria-label="大屏调整播放进度"
                      onChange={(event) => onSeek?.(Number(event.target.value))}
                    />
                  ) : null}
                </div>
                <div className="progress-time">
                  <span>{formatDuration(progress)}</span>
                  <span>{formatDuration(duration)}</span>
                </div>
              </div>
              <div className="kiosk-footer-row">
                <div className="kiosk-controls">
                  <button
                    type="button"
                    className="kiosk-control-btn"
                    aria-label="大屏上一首"
                    disabled={transportDisabled}
                    onClick={() => onAction("previous")}
                  >
                    <SkipBack size={20} fill="currentColor" />
                  </button>
                  <button
                    type="button"
                    className="kiosk-control-btn is-primary"
                    aria-label={isPlaying ? "大屏暂停" : "大屏播放"}
                    disabled={transportDisabled}
                    onClick={() => onAction(isPlaying ? "pause" : "play")}
                  >
                    {isPlaying ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
                  </button>
                  <button
                    type="button"
                    className="kiosk-control-btn"
                    aria-label="大屏下一首"
                    disabled={transportDisabled}
                    onClick={() => onAction("next")}
                  >
                    <SkipForward size={20} fill="currentColor" />
                  </button>
                </div>
                {queue.length > 0 ? (
                  <div className="kiosk-up-next">
                    <span>接下来：</span>
                    {queue.slice(0, 3).map((entry) => (
                      <em key={`${entry.uri}-${entry.position}`}>
                        {entry.name}（{itemArtist(entry)}）
                      </em>
                    ))}
                  </div>
                ) : (
                  <div className="kiosk-up-next"><span>队列暂无待播歌曲</span></div>
                )}
              </div>
            </footer>
          </div>
        </div>
      ) : null}
    </section>
  );
}
