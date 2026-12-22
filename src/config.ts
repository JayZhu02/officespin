import "dotenv/config";

import path from "node:path";

export interface AppConfig {
  dingtalk: {
    clientId: string;
    clientSecret: string;
    adminUserIds: ReadonlySet<string>;
    maxQueuedMessages: number;
    busyReplyCooldownMs: number;
  };
  spotify: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    deviceName?: string;
    proxyUrl?: string;
  };
  server: {
    host: string;
    port: number;
  };
  policy: {
    allowExplicit: boolean;
    duplicateWindowMinutes: number;
    searchResultMinutes: number;
    skipCooldownSeconds?: number;
    skipVoteThreshold?: number;
  };
  feishu?: {
    replyInThread: boolean;
    announceNowPlaying?: boolean;
    announceMentionRequester?: boolean;
    reactOnReceive?: boolean;
  };
  dataDir: string;
  runtime?: {
    releaseId: string;
    logDir: string;
    logMaxFileBytes: number;
    logRetentionDays: number;
    logMaxTotalBytes: number;
  };
}

export interface LoadConfigOptions {
  requireDingTalk?: boolean;
  requireSpotify?: boolean;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`缺少环境变量 ${name}，请先复制并填写 .env.example。`);
  }
  return value;
}

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value || undefined;
}

function integer(name: string, fallback: number, minimum: number, maximum: number): number {
  const raw = optional(name);
  if (!raw) return fallback;

  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} 必须是 ${minimum} 到 ${maximum} 之间的整数。`);
  }
  return value;
}

function boolean(name: string, fallback: boolean): boolean {
  const raw = optional(name)?.toLowerCase();
  if (!raw) return fallback;
  if (["true", "1", "yes", "on"].includes(raw)) return true;
  if (["false", "0", "no", "off"].includes(raw)) return false;
  throw new Error(`${name} 必须为 true 或 false。`);
}

function validateRedirectUri(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("SPOTIFY_REDIRECT_URI 不是合法 URL。");
  }

  const loopbackHosts = new Set(["127.0.0.1", "[::1]"]);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopbackHosts.has(url.hostname))) {
    throw new Error("SPOTIFY_REDIRECT_URI 必须使用 HTTPS；本机开发可使用 http://127.0.0.1。不能使用 localhost。");
  }

  return url.toString();
}

function validateProxyUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("SPOTIFY_PROXY_URL 不是合法 URL。");
  }
  if (!new Set(["http:", "https:"]).has(url.protocol) || !url.hostname) {
    throw new Error("SPOTIFY_PROXY_URL 必须是 http:// 或 https:// 代理地址。");
  }
  if (url.username || url.password) {
    throw new Error("SPOTIFY_PROXY_URL 不能在地址中包含账号或密码。");
  }
  return url.toString();
}

export function loadConfig(options: LoadConfigOptions = {}): AppConfig {
  const requireDingTalk = options.requireDingTalk ?? false;
  const requireSpotify = options.requireSpotify ?? false;
  const clientId = requireDingTalk ? required("DINGTALK_CLIENT_ID") : optional("DINGTALK_CLIENT_ID") ?? "local-simulator";
  const clientSecret = requireDingTalk
    ? required("DINGTALK_CLIENT_SECRET")
    : optional("DINGTALK_CLIENT_SECRET") ?? "local-simulator";

  const adminUserIds = new Set(
    (optional("DINGTALK_ADMIN_USER_IDS") ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );

  return {
    dingtalk: {
      clientId,
      clientSecret,
      adminUserIds,
      maxQueuedMessages: integer("DINGTALK_MAX_QUEUED_MESSAGES", 100, 1, 10_000),
      busyReplyCooldownMs: integer(
        "DINGTALK_BUSY_REPLY_COOLDOWN_SECONDS",
        60,
        1,
        3_600,
      ) * 1_000,
    },
    spotify: {
      clientId: requireSpotify ? required("SPOTIFY_CLIENT_ID") : optional("SPOTIFY_CLIENT_ID") ?? "",
      clientSecret: requireSpotify
        ? required("SPOTIFY_CLIENT_SECRET")
        : optional("SPOTIFY_CLIENT_SECRET") ?? "",
      redirectUri: validateRedirectUri(
        optional("SPOTIFY_REDIRECT_URI") ?? "http://127.0.0.1:3000/auth/spotify/callback",
      ),
      deviceName: optional("SPOTIFY_DEVICE_NAME"),
      proxyUrl: validateProxyUrl(optional("SPOTIFY_PROXY_URL")),
    },
    server: {
      host: optional("SERVER_HOST") ?? "127.0.0.1",
      port: integer("PORT", 3000, 1, 65_535),
    },
    policy: {
      allowExplicit: boolean("ALLOW_EXPLICIT", false),
      duplicateWindowMinutes: integer("DUPLICATE_WINDOW_MINUTES", 180, 0, 7 * 24 * 60),
      searchResultMinutes: integer("SEARCH_RESULT_MINUTES", 10, 1, 60),
      skipCooldownSeconds: integer("SKIP_COOLDOWN_SECONDS", 0, 0, 300),
      skipVoteThreshold: integer("SKIP_VOTE_THRESHOLD", 1, 1, 10),
    },
    feishu: {
      replyInThread: boolean("FEISHU_REPLY_IN_THREAD", false),
      announceNowPlaying: boolean("FEISHU_ANNOUNCE_NOW_PLAYING", false),
      announceMentionRequester: boolean("FEISHU_ANNOUNCE_MENTION_REQUESTER", false),
      reactOnReceive: boolean("FEISHU_REACT_ON_RECEIVE", true),
    },
    dataDir: path.resolve(optional("DATA_DIR") ?? "./data"),
    runtime: {
      releaseId: optional("APP_RELEASE_ID") ?? "dev",
      logDir: path.resolve(optional("LOG_DIR") ?? "./.runtime/logs"),
      logMaxFileBytes: integer("LOG_MAX_FILE_MIB", 10, 1, 1_024) * 1024 * 1024,
      logRetentionDays: integer("LOG_RETENTION_DAYS", 14, 1, 365),
      logMaxTotalBytes: integer("LOG_MAX_TOTAL_MIB", 200, 10, 10_240) * 1024 * 1024,
    },
  };
}
