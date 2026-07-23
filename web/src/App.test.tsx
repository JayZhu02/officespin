import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App, { resolveAppView } from "./App";
import { adminApi } from "./api";
import type { AdminSettingsResponse } from "./types";

const routeSettings: AdminSettingsResponse = {
  schemaVersion: 1,
  revision: 1,
  settings: {
    activeChatPlatform: "feishu",
    feishu: {
      appId: "cli_app",
      requireMention: true,
      allowDirectMessages: true,
      adminOpenIds: ["ou_admin"],
    },
    dingtalk: {
      clientId: "ding-app",
      adminIds: ["ding-admin"],
      queueLimit: 100,
      busyCooldownSeconds: 10,
    },
    spotify: {
      clientId: "spotify-app",
      deviceName: "音箱",
      proxyUrl: "",
    },
    requestPolicy: {
      allowExplicit: false,
      deduplicateWindowMinutes: 30,
      searchSessionMinutes: 10,
    },
  },
  secrets: {
    "feishu.appSecret": { configured: true, source: "environment" },
    "dingtalk.clientSecret": { configured: true, source: "environment" },
    "spotify.clientSecret": { configured: true, source: "environment" },
  },
  platforms: [{ platform: "feishu", active: true, connected: true }],
  bootstrap: {
    host: "127.0.0.1",
    port: 3000,
    dataDir: "data",
    logDir: "logs",
  },
  spotifyAuthorized: true,
};

afterEach(() => {
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

describe("application routes", () => {
  it("resolves settings paths while keeping unknown paths on the player", () => {
    expect(resolveAppView("/settings")).toBe("settings");
    expect(resolveAppView("/settings/integrations")).toBe("settings");
    expect(resolveAppView("/")).toBe("player");
    expect(resolveAppView("/unexpected")).toBe("player");
  });

  it("renders the settings workspace directly from /settings", async () => {
    window.history.replaceState(null, "", "/settings");
    vi.spyOn(adminApi, "getSettings").mockResolvedValue(routeSettings);

    render(<App />);

    expect(await screen.findByRole("heading", { name: "集成与平台" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "设置" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("navigation", { name: "主导航" })).toBeInTheDocument();
  });
});
