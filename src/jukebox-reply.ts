import type {
  SpotifyPlayableItem,
  SpotifyPlaybackState,
  SpotifyTrack,
} from "./spotify-types.js";

export interface QueueCardEntry {
  position: number;
  item: SpotifyPlayableItem;
  requestedByName: string | null;
  estimatedWaitMs: number | null;
}

export interface MineQueuedEntry {
  position: number;
  item: SpotifyPlayableItem;
  estimatedWaitMs: number | null;
}

export type JukeboxReply =
  | {
      kind: "text";
      text: string;
    }
  | {
      kind: "search_results";
      text: string;
      sessionId: string;
      query: string;
      tracks: readonly SpotifyTrack[];
      page?: number;
      initiatedByName?: string;
      expiresInMinutes: number;
      needsChoice: boolean;
    }
  | {
      kind: "queued";
      text: string;
      track: SpotifyTrack;
      deviceName: string | null;
      queueEstimate: string;
      position: number | null;
      estimatedWaitMs: number | null;
      alreadyQueued: boolean;
      requestedByName?: string;
      persisted: boolean;
    }
  | {
      kind: "batch_queued";
      text: string;
      sourceTitle: string;
      tracks: readonly SpotifyTrack[];
      skippedCount: number;
      deviceName: string | null;
      requestedByName?: string;
    }
  | {
      kind: "queue";
      text: string;
      currentlyPlaying: SpotifyPlayableItem | null;
      currentlyPlayingRequestedByName?: string | null;
      upcoming: readonly QueueCardEntry[];
      totalUpcoming: number;
    }
  | {
      kind: "current";
      text: string;
      playback: SpotifyPlaybackState | null;
      requestedByName?: string | null;
    }
  | {
      kind: "skipped";
      text: string;
    }
  | {
      kind: "skip_vote";
      text: string;
      currentVotes: number;
      requiredVotes: number;
      voters: readonly string[];
    }
  | {
      kind: "cancelled";
      text: string;
      cancelled: boolean;
    }
  | {
      kind: "mine";
      text: string;
      userName: string;
      recentRequests: readonly {
        trackUri: string;
        trackName: string;
        artists: string;
        requestedAt: number;
      }[];
      queuedMatches: readonly MineQueuedEntry[];
      queueUnavailable: boolean;
    }
  | {
      kind: "leaderboard";
      text: string;
      totalRequests: number;
      topTracks: readonly {
        trackUri: string;
        trackName: string;
        artists: string;
        count: number;
      }[];
      topRequesters: readonly {
        requestedByName: string;
        count: number;
      }[];
    }
  | {
      kind: "help";
      text: string;
      isAdmin: boolean;
    }
  | {
      kind: "error";
      text: string;
      code?: string;
    };
