import type { AppConfig } from "./config.js";
import type { SpotifyRuntimeMetricsView } from "./control-api.js";
import { UserVisibleError } from "./errors.js";
import {
  SpotifyClient,
  type SpotifyClientOptions,
  type SpotifyReadResource,
  type SyncState,
} from "./spotify-client.js";
import type {
  SpotifyDevice,
  SpotifyPlaybackState,
  SpotifyQueue,
  SpotifyTrack,
} from "./spotify-types.js";
import { SpotifyTokenStore } from "./token-store.js";

type SpotifyConfiguration = AppConfig["spotify"];

export interface SpotifyRuntimeOptions extends SpotifyClientOptions {
  clientFactory?: (
    config: SpotifyConfiguration,
    tokenStore: SpotifyTokenStore,
    options: SpotifyClientOptions,
  ) => SpotifyClient;
}

export interface SpotifyReconfigureResult {
  configured: boolean;
  credentialsChanged: boolean;
  authorizationRequired: boolean;
}

/**
 * Stable application-facing Spotify port whose underlying client can be
 * replaced after local settings change without rebuilding the HTTP server or
 * jukebox service graph.
 */
export class SpotifyRuntime {
  private readonly clientFactory: NonNullable<SpotifyRuntimeOptions["clientFactory"]>;
  private readonly clientOptions: SpotifyClientOptions;
  private client?: SpotifyClient;
  private configuration?: SpotifyConfiguration;

  constructor(
    initialConfiguration: SpotifyConfiguration,
    private readonly tokenStore: SpotifyTokenStore,
    options: SpotifyRuntimeOptions = {},
  ) {
    this.clientFactory = options.clientFactory
      ?? ((config, store, clientOptions) => new SpotifyClient(config, store, clientOptions));
    this.clientOptions = {
      now: options.now,
      random: options.random,
      sleep: options.sleep,
      logger: options.logger,
      metrics: options.metrics,
      connectivityMonitor: options.connectivityMonitor,
    };
    this.configuration = cloneConfiguration(initialConfiguration);
  }

  async initialize(): Promise<void> {
    const configuration = this.configuration;
    if (!configuration || !isConfigured(configuration)) return;
    const client = this.createClient(configuration);
    await client.initialize();
    this.client = client;
  }

  async reconfigure(configuration: SpotifyConfiguration): Promise<SpotifyReconfigureResult> {
    const next = cloneConfiguration(configuration);
    const previous = this.configuration;
    const credentialsChanged = !previous
      || previous.clientId !== next.clientId
      || previous.clientSecret !== next.clientSecret;

    if (sameConfiguration(previous, next)) {
      return {
        configured: Boolean(this.client),
        credentialsChanged: false,
        authorizationRequired: Boolean(this.client && !this.client.isAuthorized()),
      };
    }

    if (!isConfigured(next)) {
      if (credentialsChanged) await this.tokenStore.clear();
      this.configuration = next;
      this.client = undefined;
      return {
        configured: false,
        credentialsChanged,
        authorizationRequired: true,
      };
    }

    const candidate = this.createClient(next);
    if (credentialsChanged) {
      await this.tokenStore.clear();
    }
    await candidate.initialize();

    this.configuration = next;
    this.client = candidate;
    return {
      configured: true,
      credentialsChanged,
      authorizationRequired: !candidate.isAuthorized(),
    };
  }

  isConfigured(): boolean {
    return Boolean(this.configuration && isConfigured(this.configuration));
  }

  isAuthorized(): boolean {
    return this.client?.isAuthorized() ?? false;
  }

  createAuthorizationUrl(state: string): string {
    return this.requireClient().createAuthorizationUrl(state);
  }

  exchangeAuthorizationCode(code: string): Promise<void> {
    return this.requireClient().exchangeAuthorizationCode(code);
  }

  resolveTrack(input: string, allowExplicit: boolean): Promise<SpotifyTrack> {
    return this.requireClient().resolveTrack(input, allowExplicit);
  }

  searchTracks(query: string, allowExplicit: boolean, limit = 5): Promise<SpotifyTrack[]> {
    return this.requireClient().searchTracks(query, allowExplicit, limit);
  }

  getPlaylistTracks(
    playlistId: string,
    allowExplicit: boolean,
    limit = 50,
  ): Promise<{ name: string; tracks: SpotifyTrack[] }> {
    return this.requireClient().getPlaylistTracks(playlistId, allowExplicit, limit);
  }

  addToQueue(track: SpotifyTrack): Promise<SpotifyDevice> {
    return this.requireClient().addToQueue(track);
  }

  getPlaybackState(): Promise<SpotifyPlaybackState | undefined> {
    return this.requireClient().getPlaybackState();
  }

  getQueue(): Promise<SpotifyQueue> {
    return this.requireClient().getQueue();
  }

  getDevices(): Promise<SpotifyDevice[]> {
    return this.requireClient().getDevices();
  }

  getSyncState(): SyncState {
    return this.client?.getSyncState() ?? unavailableSyncState();
  }

  getRuntimeMetrics(): SpotifyRuntimeMetricsView {
    return this.client?.getRuntimeMetrics() ?? emptyRuntimeMetrics();
  }

  invalidateReadCache(...resources: SpotifyReadResource[]): void {
    this.client?.invalidateReadCache(...resources);
  }

  getSelectedDeviceId(): string | undefined {
    return this.client?.getSelectedDeviceId();
  }

  selectDevice(deviceId: string, play = false): Promise<SpotifyDevice> {
    return this.requireClient().selectDevice(deviceId, play);
  }

  skipToNext(): Promise<void> {
    return this.requireClient().skipToNext();
  }

  skipToPrevious(): Promise<void> {
    return this.requireClient().skipToPrevious();
  }

  pause(): Promise<void> {
    return this.requireClient().pause();
  }

  resume(): Promise<void> {
    return this.requireClient().resume();
  }

  setVolume(volumePercent: number): Promise<void> {
    return this.requireClient().setVolume(volumePercent);
  }

  seekToPosition(positionMs: number): Promise<void> {
    return this.requireClient().seekToPosition(positionMs);
  }

  private createClient(configuration: SpotifyConfiguration): SpotifyClient {
    return this.clientFactory(configuration, this.tokenStore, this.clientOptions);
  }

  private requireClient(): SpotifyClient {
    if (this.client) return this.client;
    throw new UserVisibleError(
      "请先在本机“设置 → 集成与平台”中配置 Spotify，然后完成授权。",
      "SPOTIFY_NOT_CONFIGURED",
    );
  }
}

function isConfigured(configuration: SpotifyConfiguration): boolean {
  return Boolean(configuration.clientId.trim() && configuration.clientSecret.trim());
}

function cloneConfiguration(configuration: SpotifyConfiguration): SpotifyConfiguration {
  return {
    clientId: configuration.clientId.trim(),
    clientSecret: configuration.clientSecret.trim(),
    redirectUri: configuration.redirectUri,
    deviceName: configuration.deviceName?.trim() || undefined,
    proxyUrl: configuration.proxyUrl,
  };
}

function sameConfiguration(
  left: SpotifyConfiguration | undefined,
  right: SpotifyConfiguration,
): boolean {
  return Boolean(
    left
    && left.clientId === right.clientId
    && left.clientSecret === right.clientSecret
    && left.redirectUri === right.redirectUri
    && left.deviceName === right.deviceName
    && left.proxyUrl === right.proxyUrl
  );
}

function unavailableSyncState(): SyncState {
  return {
    status: "stale",
    lastSuccessfulAt: null,
    resourceLastSuccessfulAt: {
      playback: null,
      queue: null,
      devices: null,
    },
    nextCheckAt: null,
    nextRetryAt: null,
    consecutiveFailures: 0,
    staleResources: ["playback", "queue", "devices"],
  };
}

function emptyRuntimeMetrics(): SpotifyRuntimeMetricsView {
  return {
    apiAttempts: 0,
    cacheHits: 0,
    coalescedReads: 0,
    staleResponses: 0,
    circuitRejections: 0,
    connectivityChecks: 0,
    recoveryProbes: 0,
  };
}
