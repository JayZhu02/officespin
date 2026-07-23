import assert from "node:assert/strict";
import test from "node:test";

import type { AppConfig } from "../src/config.js";
import { SpotifyRuntime } from "../src/spotify-runtime.js";
import type { SpotifyClient } from "../src/spotify-client.js";
import type { SpotifyTokenStore } from "../src/token-store.js";

const baseConfiguration: AppConfig["spotify"] = {
  clientId: "client-a",
  clientSecret: "secret-a",
  redirectUri: "http://127.0.0.1:3000/auth/spotify/callback",
  deviceName: "Office",
};

class FakeTokenStore {
  clearCount = 0;
  async clear(): Promise<void> {
    this.clearCount += 1;
  }
}

class FakeSpotifyClient {
  initialized = false;
  authorized = true;

  async initialize(): Promise<void> {
    this.initialized = true;
  }

  isAuthorized(): boolean {
    return this.authorized;
  }

  createAuthorizationUrl(state: string): string {
    return `https://accounts.example/authorize?state=${state}`;
  }
}

test("starts unconfigured and reports a user-visible setup error", async () => {
  const store = new FakeTokenStore();
  const runtime = new SpotifyRuntime(
    { ...baseConfiguration, clientId: "", clientSecret: "" },
    store as unknown as SpotifyTokenStore,
    {
      clientFactory: () => new FakeSpotifyClient() as unknown as SpotifyClient,
    },
  );

  await runtime.initialize();
  assert.equal(runtime.isConfigured(), false);
  assert.equal(runtime.isAuthorized(), false);
  assert.throws(() => runtime.createAuthorizationUrl("state"), /设置 → 集成与平台/);
});

test("reuses the stored token when only device settings change", async () => {
  const store = new FakeTokenStore();
  const clients: FakeSpotifyClient[] = [];
  const runtime = new SpotifyRuntime(baseConfiguration, store as unknown as SpotifyTokenStore, {
    clientFactory: () => {
      const client = new FakeSpotifyClient();
      clients.push(client);
      return client as unknown as SpotifyClient;
    },
  });
  await runtime.initialize();

  const result = await runtime.reconfigure({
    ...baseConfiguration,
    deviceName: "Meeting room",
  });

  assert.equal(result.credentialsChanged, false);
  assert.equal(store.clearCount, 0);
  assert.equal(clients.length, 2);
  assert.equal(clients[1]?.initialized, true);
});

test("clears authorization when Spotify application credentials change", async () => {
  const store = new FakeTokenStore();
  const clients: FakeSpotifyClient[] = [];
  const runtime = new SpotifyRuntime(baseConfiguration, store as unknown as SpotifyTokenStore, {
    clientFactory: () => {
      const client = new FakeSpotifyClient();
      if (clients.length > 0) client.authorized = false;
      clients.push(client);
      return client as unknown as SpotifyClient;
    },
  });
  await runtime.initialize();

  const result = await runtime.reconfigure({
    ...baseConfiguration,
    clientId: "client-b",
    clientSecret: "secret-b",
  });

  assert.equal(store.clearCount, 1);
  assert.equal(result.credentialsChanged, true);
  assert.equal(result.authorizationRequired, true);
  assert.equal(runtime.isAuthorized(), false);
});
