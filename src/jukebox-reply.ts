import type {
  LeaderboardPeriod,
  LyricsLineView,
  OfficeAutomationSettings,
} from "./control-api.js";
import type {
  SpotifyDevice,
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
      skipVoteThreshold?: number;
      currentSkipVotes?: number;
    }
  | {
      kind: "current";
      text: string;
      playback: SpotifyPlaybackState | null;
      requestedByName?: string | null;
      isAdmin?: boolean;
      skipVoteThreshold?: number;
      currentSkipVotes?: number;
    }
  | {
      kind: "radio";
      text: string;
      playback: SpotifyPlaybackState | null;
      currentlyPlayingRequestedByName?: string | null;
      upcoming: readonly QueueCardEntry[];
      totalUpcoming: number;
      skipVoteThreshold?: number;
      currentSkipVotes?: number;
    }
  | {
      kind: "lyrics";
      text: string;
      trackName: string | null;
      artistName: string | null;
      progressMs: number | null;
      durationMs: number | null;
      found: boolean;
      synced: boolean;
      lines: readonly LyricsLineView[];
      plainLyrics: string | null;
    }
  | {
      kind: "devices";
      text: string;
      devices: readonly SpotifyDevice[];
      isAdmin: boolean;
    }
  | {
      kind: "status";
      text: string;
      spotifySyncStatus: "fresh" | "stale" | "rate_limited" | "offline";
      spotifySyncLabel: string;
      lastSyncText: string;
      nextRetryOrCheckText: string | null;
      platformLabel: string;
      botConnected: boolean;
      botReconnecting: boolean;
      botStatusLabel: string;
      queuedMessages: number;
      droppedMessages: number;
      skipVoteThreshold: number;
      skipCooldownSeconds: number;
      duplicateWindowMinutes: number;
    }
  | {
      kind: "automation";
      text: string;
      settings: OfficeAutomationSettings;
      autoPauseSkippedToday: boolean;
      isAdmin: boolean;
    }
  | {
      kind: "skipped";
      text: string;
    }
  | {
      kind: "skip_vote";
      text: string;
      trackName?: string;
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
      period: LeaderboardPeriod;
      sinceAt: number | null;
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
      skipVoteThreshold?: number;
    }
  | {
      kind: "error";
      text: string;
      code?: string;
    };
