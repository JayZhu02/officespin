export interface SpotifyArtist {
  id: string;
  name: string;
}

export interface SpotifyImage {
  url: string;
  height?: number | null;
  width?: number | null;
}

export type ExternalMusicProvider =
  | "netease"
  | "qq"
  | "apple"
  | "kugou"
  | "kuwo"
  | "bilibili"
  | "youtube";

/** Records the catalog entry that was conservatively matched to this Spotify track. */
export interface ExternalMusicSource {
  provider: ExternalMusicProvider;
  id: string;
  name: string;
  artists: string[];
  externalUrl: string;
}

export interface SpotifyTrack {
  id: string;
  uri: string;
  name: string;
  duration_ms: number;
  explicit: boolean;
  is_playable?: boolean;
  artists: SpotifyArtist[];
  album?: {
    name: string;
    images?: SpotifyImage[];
  };
  external_urls?: {
    spotify?: string;
  };
  catalog_source?: ExternalMusicSource;
}

export interface SpotifyEpisode {
  id: string;
  uri: string;
  name: string;
  duration_ms: number;
  explicit: boolean;
  is_playable?: boolean;
  show?: {
    name: string;
  };
  external_urls?: {
    spotify?: string;
  };
}

export type SpotifyPlayableItem = SpotifyTrack | SpotifyEpisode;

export interface SpotifyDevice {
  id: string | null;
  is_active: boolean;
  is_private_session: boolean;
  is_restricted: boolean;
  name: string;
  type: string;
  volume_percent: number | null;
}

export interface SpotifyPlaybackState {
  is_playing: boolean;
  progress_ms: number | null;
  item: SpotifyPlayableItem | null;
  device?: SpotifyDevice;
}

export interface SpotifyQueue {
  currently_playing: SpotifyPlayableItem | null;
  queue: SpotifyPlayableItem[];
}
