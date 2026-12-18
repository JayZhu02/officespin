import type {
  BotConnectionView,
  JukeboxSnapshot,
  QueueView,
  StaleResource,
  SyncState,
} from "./control-api.js";
import type { ActiveChatPlatformState } from "./chat-platform-runtime.js";
import type { ChatConnectionState, ChatPlatform } from "./chat-platform.js";
import type { DingTalkConnectionState } from "./dingtalk-bot.js";
import { toDeviceViews, toPlaybackView, toQueueView } from "./player-view.js";
import { playbackRemainingMs } from "./queue-projection.js";
import type {
  SpotifyDevice,
  SpotifyPlaybackState,
  SpotifyQueue,
} from "./spotify-types.js";

export interface SnapshotSpotifyPort {
  isAuthorized(): boolean;
  getPlaybackState(): Promise<SpotifyPlaybackState | undefined>;
  getQueue(): Promise<SpotifyQueue>;
  getDevices(): Promise<SpotifyDevice[]>;
  getSelectedDeviceId(): string | undefined;
  getSyncState?(): SyncState | (Omit<SyncState, "resourceLastSuccessfulAt" | "nextCheckAt"> & {
    resourceLastSuccessfulAt?: SyncState["resourceLastSuccessfulAt"];
    nextCheckAt?: string | null;
  });
}

export interface SnapshotRequestHistoryPort {
  matchQueueRequests(
    queueItems: readonly { uri?: string }[],
  ): Array<{ requestedByName: string; requestedAt: number } | null>;
  matchTrackRequest?(
    item: { uri?: string } | null | undefined,
  ): { requestedByName: string; requestedAt: number } | null;
}

export interface JukeboxSnapshotServiceOptions {
  configuredDeviceName?: string;
  requestHistory?: SnapshotRequestHistoryPort;
  getDingTalkState?: () => DingTalkConnectionState;
  getChatState?: () => ActiveChatPlatformState | undefined;
  now?: () => number;
}

/** Owns the partial-success snapshot contract shared by the browser routes. */
export class JukeboxSnapshotService {
  private readonly now: () => number;

  constructor(
    private readonly spotify: SnapshotSpotifyPort,
    private readonly options: JukeboxSnapshotServiceOptions = {},
  ) {
    this.now = options.now ?? Date.now;
  }

  async getSnapshot(): Promise<JukeboxSnapshot> {
    if (!this.spotify.isAuthorized()) {
      const generatedAt = new Date(this.now()).toISOString();
      return {
        schemaVersion: 1,
        generatedAt,
        authorized: false,
        playback: null,
        queue: toQueueView(),
        devices: [],
        selectedDeviceId: null,
        sync: syncStateView(this.spotify, this.now),
        bot: activeBotConnectionView(this.options),
      };
    }

    const [playbackResult, queueResult, devicesResult] = await Promise.allSettled([
      this.spotify.getPlaybackState(),
      this.spotify.getQueue(),
      this.spotify.getDevices(),
    ]);
    const generatedAt = new Date(this.now()).toISOString();
    const playback = fulfilledValue(playbackResult);
    const queue = fulfilledValue(queueResult);
    const devices = fulfilledValue(devicesResult) ?? [];
    const selectedDeviceId = selectEffectiveDeviceId(
      devices,
      this.spotify.getSelectedDeviceId(),
      this.options.configuredDeviceName,
    );
    const failedResources: StaleResource[] = [];
    if (playbackResult.status === "rejected") failedResources.push("playback");
    if (queueResult.status === "rejected") failedResources.push("queue");
    if (devicesResult.status === "rejected") failedResources.push("devices");

    return {
      schemaVersion: 1,
      generatedAt,
      authorized: true,
      playback: playbackResult.status === "fulfilled"
        ? toPlaybackView(
            playback,
            selectedDeviceId,
            playback?.item
              ? this.options.requestHistory?.matchTrackRequest?.(playback.item) ?? null
              : null,
          )
        : null,
      queue: queue ? this.queueView(queue, playback, generatedAt) : toQueueView(),
      devices: toDeviceViews(devices, selectedDeviceId),
      selectedDeviceId,
      sync: syncStateWithReadFailures(syncStateView(this.spotify, this.now), failedResources),
      bot: activeBotConnectionView(this.options),
    };
  }

  queueView(
    queue: SpotifyQueue,
    playback?: SpotifyPlaybackState,
    estimatedAt?: string,
  ): QueueView {
    // Attribution must inspect the complete queue before the browser projection
    // is capped, otherwise a duplicate after item 30 can look unique.
    const attributions = this.options.requestHistory?.matchQueueRequests(queue.queue);
    return toQueueView(queue, {
      attributions,
      currentRemainingMs: playbackRemainingMs(playback),
      estimatedAt,
    });
  }
}

export function syncStateView(
  spotify: Pick<SnapshotSpotifyPort, "isAuthorized" | "getSyncState">,
  now: () => number = Date.now,
): SyncState {
  if (spotify.getSyncState) {
    try {
      const raw = spotify.getSyncState();
      const lastSuccessfulAt = raw.lastSuccessfulAt ?? null;
      return {
        status: raw.status,
        lastSuccessfulAt,
        resourceLastSuccessfulAt: raw.resourceLastSuccessfulAt ?? {
          playback: lastSuccessfulAt,
          queue: lastSuccessfulAt,
          devices: lastSuccessfulAt,
        },
        nextCheckAt: raw.nextCheckAt ?? null,
        nextRetryAt: raw.nextRetryAt ?? null,
        consecutiveFailures: raw.consecutiveFailures,
        staleResources: raw.staleResources,
      };
    } catch {
      return unavailableSyncState(spotify.isAuthorized());
    }
  }
  const authorized = spotify.isAuthorized();
  const lastSuccessfulAt = authorized ? new Date(now()).toISOString() : null;
  return {
    status: authorized ? "fresh" : "stale",
    lastSuccessfulAt,
    resourceLastSuccessfulAt: {
      playback: lastSuccessfulAt,
      queue: lastSuccessfulAt,
      devices: lastSuccessfulAt,
    },
    nextCheckAt: null,
    nextRetryAt: null,
    consecutiveFailures: 0,
    staleResources: authorized ? [] : ["playback", "queue", "devices"],
  };
}

function unavailableSyncState(authorized: boolean): SyncState {
  return {
    status: authorized ? "offline" : "stale",
    lastSuccessfulAt: null,
    resourceLastSuccessfulAt: { playback: null, queue: null, devices: null },
    nextCheckAt: null,
    nextRetryAt: null,
    consecutiveFailures: 1,
    staleResources: ["playback", "queue", "devices"],
  };
}

export function botConnectionView(
  provider: (() => ChatConnectionState) | undefined,
  platform?: ChatPlatform,
): BotConnectionView | null {
  if (!provider) return null;
  try {
    const state = provider();
    return {
      ...state,
      ...(platform ? { platform } : {}),
      queuedMessages: nonNegativeInteger(state.queuedMessages),
      droppedMessages: nonNegativeInteger(state.droppedMessages),
    };
  } catch {
    return {
      ...(platform ? { platform } : {}),
      connected: false,
      reconnecting: false,
      queuedMessages: 0,
      droppedMessages: 0,
      status: "disconnected",
    };
  }
}

function activeBotConnectionView(
  options: Pick<JukeboxSnapshotServiceOptions, "getChatState" | "getDingTalkState">,
): BotConnectionView | null {
  if (options.getChatState) {
    let active: ActiveChatPlatformState | undefined;
    try {
      active = options.getChatState();
    } catch {
      return null;
    }
    if (!active) return null;
    return botConnectionView(() => active!.state, active.platform);
  }
  return botConnectionView(options.getDingTalkState, "dingtalk");
}

export function selectEffectiveDeviceId(
  devices: readonly SpotifyDevice[],
  explicitlySelectedId: string | undefined,
  configuredName: string | undefined,
): string | null {
  const usableDevices = devices.filter((device) => device.id && !device.is_restricted);
  if (explicitlySelectedId) return explicitlySelectedId;
  if (configuredName) {
    return usableDevices.find(
      (device) => device.name.localeCompare(configuredName, undefined, { sensitivity: "accent" }) === 0,
    )?.id ?? null;
  }
  return usableDevices.find((device) => device.is_active)?.id
    ?? (usableDevices.length === 1 ? usableDevices[0]?.id ?? null : null);
}

function syncStateWithReadFailures(
  sync: SyncState,
  failedResources: readonly StaleResource[],
): SyncState {
  if (failedResources.length === 0) return sync;
  return {
    ...sync,
    status: sync.status === "fresh" ? "stale" : sync.status,
    staleResources: [...new Set([...sync.staleResources, ...failedResources])],
  };
}

function fulfilledValue<T>(result: PromiseSettledResult<T>): T | undefined {
  return result.status === "fulfilled" ? result.value : undefined;
}

function nonNegativeInteger(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}
