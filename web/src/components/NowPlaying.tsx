import {
  AlertTriangle,
  Disc3,
  ExternalLink,
  LoaderCircle,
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
import { type CSSProperties, useEffect, useRef } from "react";
import { formatDuration, itemAlbum, itemArtist, itemArtwork } from "../format";
import type { DeviceIssue, PlaybackView, PlayerAction } from "../types";

interface NowPlayingProps {
  authorized: boolean;
  loading: boolean;
  playback: PlaybackView | null;
  deviceIssue: DeviceIssue;
  busyAction: PlayerAction | null;
  controlsDisabled: boolean;
  onAction: (action: PlayerAction) => void;
  onVolume: (volume: number) => void;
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

export function NowPlaying({
  authorized,
  loading,
  playback,
  deviceIssue,
  busyAction,
  controlsDisabled,
  onAction,
  onVolume,
}: NowPlayingProps) {
  const item = playback?.item ?? null;
  const artwork = itemArtwork(item);
  const duration = item?.durationMs ?? 0;
  const progress = Math.min(playback?.progressMs ?? 0, duration);
  const progressPercent = duration > 0 ? (progress / duration) * 100 : 0;
  const isPlaying = playback?.isPlaying ?? false;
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
          <p className="section-label">{loading ? "正在同步" : item ? "正在播放" : "播放器待命"}</p>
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
              className="progress-track"
              role="progressbar"
              aria-label="播放进度"
              aria-valuemin={0}
              aria-valuemax={duration}
              aria-valuenow={progress}
              aria-valuetext={`${formatDuration(progress)} / ${formatDuration(duration)}`}
            >
              {duration > 0 ? <span style={{ width: `${progressPercent}%` }} /> : null}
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
    </section>
  );
}
