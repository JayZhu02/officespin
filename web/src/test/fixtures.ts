import type {
  DeviceView,
  JukeboxSnapshot,
  PlaybackView,
  PlayerItemView,
  QueueItemView,
} from "../types";

export const track: PlayerItemView = {
  id: "track-1",
  uri: "spotify:track:track-1",
  name: "晴天",
  subtitle: "周杰伦",
  album: "叶惠美",
  imageUrl: "https://images.example/track-1.jpg",
  durationMs: 269_000,
  externalUrl: "https://open.spotify.com/track/track-1",
  explicit: false,
  type: "track",
};

export const nextTrack: QueueItemView = {
  ...track,
  id: "track-2",
  uri: "spotify:track:track-2",
  name: "夜曲",
  album: "十一月的萧邦",
  durationMs: 226_000,
  position: 1,
  requestedByName: "小林",
  requestedAt: "2026-07-21T06:00:00.000Z",
  estimatedWaitMs: 75_000,
};

export const activeDevice: DeviceView = {
  id: "device-main",
  name: "办公室电脑",
  type: "Computer",
  isActive: true,
  isRestricted: false,
  volumePercent: 42,
  isSelected: true,
};

export const speakerDevice: DeviceView = {
  id: "device-speaker",
  name: "会议室音箱",
  type: "Speaker",
  isActive: false,
  isRestricted: false,
  volumePercent: 65,
  isSelected: false,
};

export const playback: PlaybackView = {
  isPlaying: true,
  progressMs: 92_000,
  item: track,
  device: activeDevice,
};

export function jukeboxSnapshot(
  overrides: Partial<JukeboxSnapshot> = {},
): JukeboxSnapshot {
  return {
    authorized: true,
    playback,
    queue: { currentlyPlaying: playback.item, items: [nextTrack] },
    devices: [activeDevice, speakerDevice],
    selectedDeviceId: activeDevice.id,
    sync: {
      status: "fresh",
      lastSuccessfulAt: new Date().toISOString(),
      nextRetryAt: null,
      consecutiveFailures: 0,
      staleResources: [],
    },
    ...overrides,
  };
}
