export const RUNTIME_SETTINGS_SCHEMA_VERSION = 1 as const;

export type ChatPlatform = "dingtalk" | "feishu" | "wecom";
export type RuntimeOverrideMode = "inherit" | "replace" | "clear";
export type RuntimeSettingSource = "environment" | "stored" | "default" | "cleared";

export type RuntimeSettingOverride<T> =
  | { mode: "inherit" }
  | { mode: "replace"; value: T }
  | { mode: "clear" };

export interface RuntimeSettings {
  activeChatPlatform: ChatPlatform | null;
  dingtalk: {
    clientId: string | null;
    clientSecret: string | null;
    adminUserIds: readonly string[];
    maxQueuedMessages: number;
    busyReplyCooldownMs: number;
  };
  feishu: {
    appId: string | null;
    appSecret: string | null;
    adminUserIds: readonly string[];
    maxQueuedMessages: number;
    busyReplyCooldownMs: number;
    requireMention: boolean;
    allowDirectMessages: boolean;
    replyInThread: boolean;
    announceNowPlaying: boolean;
    announceMentionRequester: boolean;
    reactOnReceive: boolean;
  };
  wecom: {
    botId: string | null;
    secret: string | null;
    adminUserIds: readonly string[];
    maxQueuedMessages: number;
    busyReplyCooldownMs: number;
    allowDirectMessages: boolean;
  };
  spotify: {
    clientId: string | null;
    clientSecret: string | null;
    deviceName: string | null;
    proxyUrl: string | null;
  };
  policy: {
    allowExplicit: boolean;
    duplicateWindowMinutes: number;
    searchResultMinutes: number;
    skipCooldownSeconds: number;
    skipVoteThreshold: number;
  };
}

export interface RuntimeSettingsEnvironment {
  activeChatPlatform?: ChatPlatform | null;
  dingtalk?: Partial<RuntimeSettings["dingtalk"]>;
  feishu?: Partial<RuntimeSettings["feishu"]>;
  wecom?: Partial<RuntimeSettings["wecom"]>;
  spotify?: Partial<RuntimeSettings["spotify"]>;
  policy?: Partial<RuntimeSettings["policy"]>;
}

export interface RuntimeSettingsOverrides {
  activeChatPlatform: RuntimeSettingOverride<ChatPlatform>;
  dingtalk: {
    clientId: RuntimeSettingOverride<string>;
    adminUserIds: RuntimeSettingOverride<readonly string[]>;
    maxQueuedMessages: RuntimeSettingOverride<number>;
    busyReplyCooldownMs: RuntimeSettingOverride<number>;
  };
  feishu: {
    appId: RuntimeSettingOverride<string>;
    adminUserIds: RuntimeSettingOverride<readonly string[]>;
    maxQueuedMessages: RuntimeSettingOverride<number>;
    busyReplyCooldownMs: RuntimeSettingOverride<number>;
    requireMention: RuntimeSettingOverride<boolean>;
    allowDirectMessages: RuntimeSettingOverride<boolean>;
    replyInThread: RuntimeSettingOverride<boolean>;
    announceNowPlaying: RuntimeSettingOverride<boolean>;
    announceMentionRequester: RuntimeSettingOverride<boolean>;
    reactOnReceive: RuntimeSettingOverride<boolean>;
  };
  wecom: {
    botId: RuntimeSettingOverride<string>;
    adminUserIds: RuntimeSettingOverride<readonly string[]>;
    maxQueuedMessages: RuntimeSettingOverride<number>;
    busyReplyCooldownMs: RuntimeSettingOverride<number>;
    allowDirectMessages: RuntimeSettingOverride<boolean>;
  };
  spotify: {
    clientId: RuntimeSettingOverride<string>;
    deviceName: RuntimeSettingOverride<string>;
    proxyUrl: RuntimeSettingOverride<string>;
  };
  policy: {
    allowExplicit: RuntimeSettingOverride<boolean>;
    duplicateWindowMinutes: RuntimeSettingOverride<number>;
    searchResultMinutes: RuntimeSettingOverride<number>;
    skipCooldownSeconds: RuntimeSettingOverride<number>;
    skipVoteThreshold: RuntimeSettingOverride<number>;
  };
}

export interface RuntimeSecretOverrides {
  dingtalk: {
    clientSecret: RuntimeSettingOverride<string>;
  };
  feishu: {
    appSecret: RuntimeSettingOverride<string>;
  };
  wecom: {
    secret: RuntimeSettingOverride<string>;
  };
  spotify: {
    clientSecret: RuntimeSettingOverride<string>;
  };
}

export interface RuntimeSettingsOverridesPatch {
  activeChatPlatform?: RuntimeSettingOverride<ChatPlatform>;
  dingtalk?: Partial<RuntimeSettingsOverrides["dingtalk"]>;
  feishu?: Partial<RuntimeSettingsOverrides["feishu"]>;
  wecom?: Partial<RuntimeSettingsOverrides["wecom"]>;
  spotify?: Partial<RuntimeSettingsOverrides["spotify"]>;
  policy?: Partial<RuntimeSettingsOverrides["policy"]>;
}

export interface RuntimeSecretOverridesPatch {
  dingtalk?: Partial<RuntimeSecretOverrides["dingtalk"]>;
  feishu?: Partial<RuntimeSecretOverrides["feishu"]>;
  wecom?: Partial<RuntimeSecretOverrides["wecom"]>;
  spotify?: Partial<RuntimeSecretOverrides["spotify"]>;
}

export interface RuntimeSettingsUpdateRequest {
  expectedRevision: number;
  settings?: RuntimeSettingsOverridesPatch;
  secrets?: RuntimeSecretOverridesPatch;
}

export interface RuntimeValueView<T> {
  value: T;
  source: RuntimeSettingSource;
  mode: RuntimeOverrideMode;
}

export interface RuntimeSecretView {
  configured: boolean;
  source: RuntimeSettingSource;
  mode: RuntimeOverrideMode;
}

export interface RuntimeSettingsView {
  schemaVersion: typeof RUNTIME_SETTINGS_SCHEMA_VERSION;
  revision: number;
  activeChatPlatform: RuntimeValueView<ChatPlatform | null>;
  dingtalk: {
    clientId: RuntimeValueView<string | null>;
    clientSecret: RuntimeSecretView;
    adminUserIds: RuntimeValueView<readonly string[]>;
    maxQueuedMessages: RuntimeValueView<number>;
    busyReplyCooldownMs: RuntimeValueView<number>;
  };
  feishu: {
    appId: RuntimeValueView<string | null>;
    appSecret: RuntimeSecretView;
    adminUserIds: RuntimeValueView<readonly string[]>;
    maxQueuedMessages: RuntimeValueView<number>;
    busyReplyCooldownMs: RuntimeValueView<number>;
    requireMention: RuntimeValueView<boolean>;
    allowDirectMessages: RuntimeValueView<boolean>;
    replyInThread: RuntimeValueView<boolean>;
    announceNowPlaying: RuntimeValueView<boolean>;
    announceMentionRequester: RuntimeValueView<boolean>;
    reactOnReceive: RuntimeValueView<boolean>;
  };
  wecom: {
    botId: RuntimeValueView<string | null>;
    secret: RuntimeSecretView;
    adminUserIds: RuntimeValueView<readonly string[]>;
    maxQueuedMessages: RuntimeValueView<number>;
    busyReplyCooldownMs: RuntimeValueView<number>;
    allowDirectMessages: RuntimeValueView<boolean>;
  };
  spotify: {
    clientId: RuntimeValueView<string | null>;
    clientSecret: RuntimeSecretView;
    deviceName: RuntimeValueView<string | null>;
    proxyUrl: RuntimeValueView<string | null>;
  };
  policy: {
    allowExplicit: RuntimeValueView<boolean>;
    duplicateWindowMinutes: RuntimeValueView<number>;
    searchResultMinutes: RuntimeValueView<number>;
    skipCooldownSeconds: RuntimeValueView<number>;
    skipVoteThreshold: RuntimeValueView<number>;
  };
}

export const DEFAULT_RUNTIME_SETTINGS: RuntimeSettings = {
  activeChatPlatform: null,
  dingtalk: {
    clientId: null,
    clientSecret: null,
    adminUserIds: [],
    maxQueuedMessages: 100,
    busyReplyCooldownMs: 60_000,
  },
  feishu: {
    appId: null,
    appSecret: null,
    adminUserIds: [],
    maxQueuedMessages: 100,
    busyReplyCooldownMs: 60_000,
    requireMention: true,
    allowDirectMessages: true,
    replyInThread: false,
    announceNowPlaying: false,
    announceMentionRequester: false,
    reactOnReceive: true,
  },
  wecom: {
    botId: null,
    secret: null,
    adminUserIds: [],
    maxQueuedMessages: 100,
    busyReplyCooldownMs: 60_000,
    allowDirectMessages: true,
  },
  spotify: {
    clientId: null,
    clientSecret: null,
    deviceName: null,
    proxyUrl: null,
  },
  policy: {
    allowExplicit: false,
    duplicateWindowMinutes: 180,
    searchResultMinutes: 10,
    skipCooldownSeconds: 0,
    skipVoteThreshold: 1,
  },
};

export class RuntimeSettingsValidationError extends Error {
  readonly code = "RUNTIME_SETTINGS_INVALID";

  constructor(
    message: string,
    readonly field?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RuntimeSettingsValidationError";
  }
}

export function createInheritedRuntimeSettingsOverrides(): RuntimeSettingsOverrides {
  return {
    activeChatPlatform: inherit(),
    dingtalk: {
      clientId: inherit(),
      adminUserIds: inherit(),
      maxQueuedMessages: inherit(),
      busyReplyCooldownMs: inherit(),
    },
    feishu: {
      appId: inherit(),
      adminUserIds: inherit(),
      maxQueuedMessages: inherit(),
      busyReplyCooldownMs: inherit(),
      requireMention: inherit(),
      allowDirectMessages: inherit(),
      replyInThread: inherit(),
      announceNowPlaying: inherit(),
      announceMentionRequester: inherit(),
      reactOnReceive: inherit(),
    },
    wecom: {
      botId: inherit(),
      adminUserIds: inherit(),
      maxQueuedMessages: inherit(),
      busyReplyCooldownMs: inherit(),
      allowDirectMessages: inherit(),
    },
    spotify: {
      clientId: inherit(),
      deviceName: inherit(),
      proxyUrl: inherit(),
    },
    policy: {
      allowExplicit: inherit(),
      duplicateWindowMinutes: inherit(),
      searchResultMinutes: inherit(),
      skipCooldownSeconds: inherit(),
      skipVoteThreshold: inherit(),
    },
  };
}

export function createInheritedRuntimeSecretOverrides(): RuntimeSecretOverrides {
  return {
    dingtalk: { clientSecret: inherit() },
    feishu: { appSecret: inherit() },
    wecom: { secret: inherit() },
    spotify: { clientSecret: inherit() },
  };
}

export function runtimeSettingsEnvironmentFromProcessEnv(
  env: NodeJS.ProcessEnv = process.env,
): RuntimeSettingsEnvironment {
  const dingtalkClientId = optionalString(env.DINGTALK_CLIENT_ID);
  const dingtalkClientSecret = optionalString(env.DINGTALK_CLIENT_SECRET);
  const feishuAppId = optionalString(env.FEISHU_APP_ID);
  const feishuAppSecret = optionalString(env.FEISHU_APP_SECRET);
  const wecomBotId = optionalString(env.WECOM_BOT_ID);
  const wecomSecret = optionalString(env.WECOM_BOT_SECRET);

  return compactEnvironment({
    activeChatPlatform: readActivePlatform(
      env.ACTIVE_CHAT_PLATFORM,
      Boolean(dingtalkClientId || dingtalkClientSecret),
      Boolean(feishuAppId || feishuAppSecret),
      Boolean(wecomBotId || wecomSecret),
    ),
    dingtalk: {
      clientId: dingtalkClientId,
      clientSecret: dingtalkClientSecret,
      adminUserIds: optionalCsv(env.DINGTALK_ADMIN_USER_IDS),
      maxQueuedMessages: optionalInteger(
        env.DINGTALK_MAX_QUEUED_MESSAGES,
        "DINGTALK_MAX_QUEUED_MESSAGES",
        1,
        10_000,
      ),
      busyReplyCooldownMs: optionalSecondsAsMilliseconds(
        env.DINGTALK_BUSY_REPLY_COOLDOWN_SECONDS,
        "DINGTALK_BUSY_REPLY_COOLDOWN_SECONDS",
      ),
    },
    feishu: {
      appId: feishuAppId,
      appSecret: feishuAppSecret,
      adminUserIds: optionalCsv(env.FEISHU_ADMIN_USER_IDS),
      maxQueuedMessages: optionalInteger(
        env.FEISHU_MAX_QUEUED_MESSAGES,
        "FEISHU_MAX_QUEUED_MESSAGES",
        1,
        10_000,
      ),
      busyReplyCooldownMs: optionalSecondsAsMilliseconds(
        env.FEISHU_BUSY_REPLY_COOLDOWN_SECONDS,
        "FEISHU_BUSY_REPLY_COOLDOWN_SECONDS",
      ),
      requireMention: optionalBoolean(env.FEISHU_REQUIRE_MENTION, "FEISHU_REQUIRE_MENTION"),
      allowDirectMessages: optionalBoolean(
        env.FEISHU_ALLOW_DIRECT_MESSAGES,
        "FEISHU_ALLOW_DIRECT_MESSAGES",
      ),
      replyInThread: optionalBoolean(env.FEISHU_REPLY_IN_THREAD, "FEISHU_REPLY_IN_THREAD"),
      announceNowPlaying: optionalBoolean(
        env.FEISHU_ANNOUNCE_NOW_PLAYING,
        "FEISHU_ANNOUNCE_NOW_PLAYING",
      ),
      announceMentionRequester: optionalBoolean(
        env.FEISHU_ANNOUNCE_MENTION_REQUESTER,
        "FEISHU_ANNOUNCE_MENTION_REQUESTER",
      ),
      reactOnReceive: optionalBoolean(env.FEISHU_REACT_ON_RECEIVE, "FEISHU_REACT_ON_RECEIVE"),
    },
    wecom: {
      botId: wecomBotId,
      secret: wecomSecret,
      adminUserIds: optionalCsv(env.WECOM_ADMIN_USER_IDS),
      maxQueuedMessages: optionalInteger(
        env.WECOM_MAX_QUEUED_MESSAGES,
        "WECOM_MAX_QUEUED_MESSAGES",
        1,
        10_000,
      ),
      busyReplyCooldownMs: optionalSecondsAsMilliseconds(
        env.WECOM_BUSY_REPLY_COOLDOWN_SECONDS,
        "WECOM_BUSY_REPLY_COOLDOWN_SECONDS",
      ),
      allowDirectMessages: optionalBoolean(
        env.WECOM_ALLOW_DIRECT_MESSAGES,
        "WECOM_ALLOW_DIRECT_MESSAGES",
      ),
    },
    spotify: {
      clientId: optionalString(env.SPOTIFY_CLIENT_ID),
      clientSecret: optionalString(env.SPOTIFY_CLIENT_SECRET),
      deviceName: optionalString(env.SPOTIFY_DEVICE_NAME),
      proxyUrl: optionalProxyUrl(env.SPOTIFY_PROXY_URL, "SPOTIFY_PROXY_URL"),
    },
    policy: {
      allowExplicit: optionalBoolean(env.ALLOW_EXPLICIT, "ALLOW_EXPLICIT"),
      duplicateWindowMinutes: optionalInteger(
        env.DUPLICATE_WINDOW_MINUTES,
        "DUPLICATE_WINDOW_MINUTES",
        0,
        7 * 24 * 60,
      ),
      searchResultMinutes: optionalInteger(
        env.SEARCH_RESULT_MINUTES,
        "SEARCH_RESULT_MINUTES",
        1,
        60,
      ),
      skipCooldownSeconds: optionalInteger(
        env.SKIP_COOLDOWN_SECONDS,
        "SKIP_COOLDOWN_SECONDS",
        0,
        300,
      ),
      skipVoteThreshold: optionalInteger(
        env.SKIP_VOTE_THRESHOLD,
        "SKIP_VOTE_THRESHOLD",
        1,
        10,
      ),
    },
  });
}

export function parseRuntimeSettingsOverrides(value: unknown): RuntimeSettingsOverrides {
  const root = objectAt(value, "settings");
  assertKnownKeys(root, ["activeChatPlatform", "dingtalk", "feishu", "wecom", "spotify", "policy"], "settings");
  for (const requiredKey of ["activeChatPlatform", "dingtalk", "feishu", "spotify", "policy"]) {
    if (!Object.hasOwn(root, requiredKey)) throw invalid(`settings.${requiredKey}`, "缺少该字段。");
  }
  const dingtalk = objectAt(root.dingtalk, "settings.dingtalk");
  const feishu = objectAt(root.feishu, "settings.feishu");
  const wecomRaw = root.wecom === undefined ? undefined : objectAt(root.wecom, "settings.wecom");
  const spotify = objectAt(root.spotify, "settings.spotify");
  const policy = objectAt(root.policy, "settings.policy");
  assertKeys(
    dingtalk,
    ["clientId", "adminUserIds", "maxQueuedMessages", "busyReplyCooldownMs"],
    "settings.dingtalk",
  );
  assertKnownKeys(
    feishu,
    [
      "appId",
      "adminUserIds",
      "maxQueuedMessages",
      "busyReplyCooldownMs",
      "requireMention",
      "allowDirectMessages",
      "replyInThread",
      "announceNowPlaying",
      "announceMentionRequester",
      "reactOnReceive",
    ],
    "settings.feishu",
  );
  for (const requiredKey of [
    "appId",
    "adminUserIds",
    "maxQueuedMessages",
    "busyReplyCooldownMs",
    "requireMention",
    "allowDirectMessages",
  ]) {
    if (!Object.hasOwn(feishu, requiredKey)) {
      throw invalid(`settings.feishu.${requiredKey}`, "缺少该字段。");
    }
  }
  if (wecomRaw) {
    assertKeys(
      wecomRaw,
      [
        "botId",
        "adminUserIds",
        "maxQueuedMessages",
        "busyReplyCooldownMs",
        "allowDirectMessages",
      ],
      "settings.wecom",
    );
  }
  assertKeys(spotify, ["clientId", "deviceName", "proxyUrl"], "settings.spotify");
  assertKnownKeys(
    policy,
    [
      "allowExplicit",
      "duplicateWindowMinutes",
      "searchResultMinutes",
      "skipCooldownSeconds",
      "skipVoteThreshold",
    ],
    "settings.policy",
  );
  for (const requiredKey of ["allowExplicit", "duplicateWindowMinutes", "searchResultMinutes"]) {
    if (!Object.hasOwn(policy, requiredKey)) {
      throw invalid(`settings.policy.${requiredKey}`, "缺少该字段。");
    }
  }

  return {
    activeChatPlatform: parseOverride(
      root.activeChatPlatform,
      "activeChatPlatform",
      parseChatPlatform,
    ),
    dingtalk: {
      clientId: parseOverride(dingtalk.clientId, "dingtalk.clientId", parseIdentifier),
      adminUserIds: parseOverride(
        dingtalk.adminUserIds,
        "dingtalk.adminUserIds",
        parseAdminUserIds,
      ),
      maxQueuedMessages: parseOverride(
        dingtalk.maxQueuedMessages,
        "dingtalk.maxQueuedMessages",
        (entry) => parseInteger(entry, "dingtalk.maxQueuedMessages", 1, 10_000),
      ),
      busyReplyCooldownMs: parseOverride(
        dingtalk.busyReplyCooldownMs,
        "dingtalk.busyReplyCooldownMs",
        (entry) => parseInteger(entry, "dingtalk.busyReplyCooldownMs", 1_000, 3_600_000),
      ),
    },
    feishu: {
      appId: parseOverride(feishu.appId, "feishu.appId", parseIdentifier),
      adminUserIds: parseOverride(
        feishu.adminUserIds,
        "feishu.adminUserIds",
        parseAdminUserIds,
      ),
      maxQueuedMessages: parseOverride(
        feishu.maxQueuedMessages,
        "feishu.maxQueuedMessages",
        (entry) => parseInteger(entry, "feishu.maxQueuedMessages", 1, 10_000),
      ),
      busyReplyCooldownMs: parseOverride(
        feishu.busyReplyCooldownMs,
        "feishu.busyReplyCooldownMs",
        (entry) => parseInteger(entry, "feishu.busyReplyCooldownMs", 1_000, 3_600_000),
      ),
      requireMention: parseOverride(
        feishu.requireMention,
        "feishu.requireMention",
        (entry) => parseBoolean(entry, "feishu.requireMention"),
      ),
      allowDirectMessages: parseOverride(
        feishu.allowDirectMessages,
        "feishu.allowDirectMessages",
        (entry) => parseBoolean(entry, "feishu.allowDirectMessages"),
      ),
      replyInThread: feishu.replyInThread === undefined
        ? inherit()
        : parseOverride(
            feishu.replyInThread,
            "feishu.replyInThread",
            (entry) => parseBoolean(entry, "feishu.replyInThread"),
          ),
      announceNowPlaying: feishu.announceNowPlaying === undefined
        ? inherit()
        : parseOverride(
            feishu.announceNowPlaying,
            "feishu.announceNowPlaying",
            (entry) => parseBoolean(entry, "feishu.announceNowPlaying"),
          ),
      announceMentionRequester: feishu.announceMentionRequester === undefined
        ? inherit()
        : parseOverride(
            feishu.announceMentionRequester,
            "feishu.announceMentionRequester",
            (entry) => parseBoolean(entry, "feishu.announceMentionRequester"),
          ),
      reactOnReceive: feishu.reactOnReceive === undefined
        ? inherit()
        : parseOverride(
            feishu.reactOnReceive,
            "feishu.reactOnReceive",
            (entry) => parseBoolean(entry, "feishu.reactOnReceive"),
          ),
    },
    wecom: wecomRaw
      ? {
          botId: parseOverride(wecomRaw.botId, "wecom.botId", parseIdentifier),
          adminUserIds: parseOverride(
            wecomRaw.adminUserIds,
            "wecom.adminUserIds",
            parseAdminUserIds,
          ),
          maxQueuedMessages: parseOverride(
            wecomRaw.maxQueuedMessages,
            "wecom.maxQueuedMessages",
            (entry) => parseInteger(entry, "wecom.maxQueuedMessages", 1, 10_000),
          ),
          busyReplyCooldownMs: parseOverride(
            wecomRaw.busyReplyCooldownMs,
            "wecom.busyReplyCooldownMs",
            (entry) => parseInteger(entry, "wecom.busyReplyCooldownMs", 1_000, 3_600_000),
          ),
          allowDirectMessages: parseOverride(
            wecomRaw.allowDirectMessages,
            "wecom.allowDirectMessages",
            (entry) => parseBoolean(entry, "wecom.allowDirectMessages"),
          ),
        }
      : createInheritedRuntimeSettingsOverrides().wecom,
    spotify: {
      clientId: parseOverride(spotify.clientId, "spotify.clientId", parseIdentifier),
      deviceName: parseOverride(spotify.deviceName, "spotify.deviceName", (entry) =>
        parseNonEmptyString(entry, "spotify.deviceName", 256)),
      proxyUrl: parseOverride(spotify.proxyUrl, "spotify.proxyUrl", (entry) =>
        parseProxyUrl(entry, "spotify.proxyUrl")),
    },
    policy: {
      allowExplicit: parseOverride(policy.allowExplicit, "policy.allowExplicit", (entry) =>
        parseBoolean(entry, "policy.allowExplicit")),
      duplicateWindowMinutes: parseOverride(
        policy.duplicateWindowMinutes,
        "policy.duplicateWindowMinutes",
        (entry) => parseInteger(entry, "policy.duplicateWindowMinutes", 0, 7 * 24 * 60),
      ),
      searchResultMinutes: parseOverride(
        policy.searchResultMinutes,
        "policy.searchResultMinutes",
        (entry) => parseInteger(entry, "policy.searchResultMinutes", 1, 60),
      ),
      skipCooldownSeconds: policy.skipCooldownSeconds === undefined
        ? inherit()
        : parseOverride(
            policy.skipCooldownSeconds,
            "policy.skipCooldownSeconds",
            (entry) => parseInteger(entry, "policy.skipCooldownSeconds", 0, 300),
          ),
      skipVoteThreshold: policy.skipVoteThreshold === undefined
        ? inherit()
        : parseOverride(
            policy.skipVoteThreshold,
            "policy.skipVoteThreshold",
            (entry) => parseInteger(entry, "policy.skipVoteThreshold", 1, 10),
          ),
    },
  };
}

export function parseRuntimeSecretOverrides(value: unknown): RuntimeSecretOverrides {
  const root = objectAt(value, "secrets");
  assertKnownKeys(root, ["dingtalk", "feishu", "wecom", "spotify"], "secrets");
  for (const requiredKey of ["dingtalk", "feishu", "spotify"]) {
    if (!Object.hasOwn(root, requiredKey)) throw invalid(`secrets.${requiredKey}`, "缺少该字段。");
  }
  const dingtalk = objectAt(root.dingtalk, "secrets.dingtalk");
  const feishu = objectAt(root.feishu, "secrets.feishu");
  const wecomRaw = root.wecom === undefined ? undefined : objectAt(root.wecom, "secrets.wecom");
  const spotify = objectAt(root.spotify, "secrets.spotify");
  assertKeys(dingtalk, ["clientSecret"], "secrets.dingtalk");
  assertKeys(feishu, ["appSecret"], "secrets.feishu");
  if (wecomRaw) assertKeys(wecomRaw, ["secret"], "secrets.wecom");
  assertKeys(spotify, ["clientSecret"], "secrets.spotify");

  return {
    dingtalk: {
      clientSecret: parseOverride(
        dingtalk.clientSecret,
        "dingtalk.clientSecret",
        parseSecret,
      ),
    },
    feishu: {
      appSecret: parseOverride(feishu.appSecret, "feishu.appSecret", parseSecret),
    },
    wecom: wecomRaw
      ? {
          secret: parseOverride(wecomRaw.secret, "wecom.secret", parseSecret),
        }
      : { secret: inherit() },
    spotify: {
      clientSecret: parseOverride(
        spotify.clientSecret,
        "spotify.clientSecret",
        parseSecret,
      ),
    },
  };
}

export function mergeRuntimeSettingsOverrides(
  current: RuntimeSettingsOverrides,
  patch: RuntimeSettingsOverridesPatch,
): RuntimeSettingsOverrides {
  const normalized = normalizeSettingsPatch(patch);
  return {
    activeChatPlatform: normalized.activeChatPlatform ?? current.activeChatPlatform,
    dingtalk: { ...current.dingtalk, ...normalized.dingtalk },
    feishu: { ...current.feishu, ...normalized.feishu },
    wecom: { ...current.wecom, ...normalized.wecom },
    spotify: { ...current.spotify, ...normalized.spotify },
    policy: { ...current.policy, ...normalized.policy },
  };
}

export function mergeRuntimeSecretOverrides(
  current: RuntimeSecretOverrides,
  patch: RuntimeSecretOverridesPatch,
): RuntimeSecretOverrides {
  const normalized = normalizeSecretPatch(patch);
  return {
    dingtalk: { ...current.dingtalk, ...normalized.dingtalk },
    feishu: { ...current.feishu, ...normalized.feishu },
    wecom: { ...current.wecom, ...normalized.wecom },
    spotify: { ...current.spotify, ...normalized.spotify },
  };
}

export function resolveRuntimeSettings(
  overrides: RuntimeSettingsOverrides,
  secretOverrides: RuntimeSecretOverrides,
  environment: RuntimeSettingsEnvironment,
): RuntimeSettings {
  return buildResolvedViews(overrides, secretOverrides, environment).settings;
}

export function createRuntimeSettingsView(
  revision: number,
  overrides: RuntimeSettingsOverrides,
  secretOverrides: RuntimeSecretOverrides,
  environment: RuntimeSettingsEnvironment,
): RuntimeSettingsView {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new RuntimeSettingsValidationError("revision 必须是非负安全整数。", "revision");
  }
  const resolved = buildResolvedViews(overrides, secretOverrides, environment);
  return {
    schemaVersion: RUNTIME_SETTINGS_SCHEMA_VERSION,
    revision,
    activeChatPlatform: resolved.views.activeChatPlatform,
    dingtalk: {
      clientId: resolved.views.dingtalk.clientId,
      clientSecret: secretView(resolved.views.dingtalk.clientSecret),
      adminUserIds: resolved.views.dingtalk.adminUserIds,
      maxQueuedMessages: resolved.views.dingtalk.maxQueuedMessages,
      busyReplyCooldownMs: resolved.views.dingtalk.busyReplyCooldownMs,
    },
    feishu: {
      appId: resolved.views.feishu.appId,
      appSecret: secretView(resolved.views.feishu.appSecret),
      adminUserIds: resolved.views.feishu.adminUserIds,
      maxQueuedMessages: resolved.views.feishu.maxQueuedMessages,
      busyReplyCooldownMs: resolved.views.feishu.busyReplyCooldownMs,
      requireMention: resolved.views.feishu.requireMention,
      allowDirectMessages: resolved.views.feishu.allowDirectMessages,
      replyInThread: resolved.views.feishu.replyInThread,
      announceNowPlaying: resolved.views.feishu.announceNowPlaying,
      announceMentionRequester: resolved.views.feishu.announceMentionRequester,
      reactOnReceive: resolved.views.feishu.reactOnReceive,
    },
    wecom: {
      botId: resolved.views.wecom.botId,
      secret: secretView(resolved.views.wecom.secret),
      adminUserIds: resolved.views.wecom.adminUserIds,
      maxQueuedMessages: resolved.views.wecom.maxQueuedMessages,
      busyReplyCooldownMs: resolved.views.wecom.busyReplyCooldownMs,
      allowDirectMessages: resolved.views.wecom.allowDirectMessages,
    },
    spotify: {
      clientId: resolved.views.spotify.clientId,
      clientSecret: secretView(resolved.views.spotify.clientSecret),
      deviceName: resolved.views.spotify.deviceName,
      proxyUrl: resolved.views.spotify.proxyUrl,
    },
    policy: {
      allowExplicit: resolved.views.policy.allowExplicit,
      duplicateWindowMinutes: resolved.views.policy.duplicateWindowMinutes,
      searchResultMinutes: resolved.views.policy.searchResultMinutes,
      skipCooldownSeconds: resolved.views.policy.skipCooldownSeconds,
      skipVoteThreshold: resolved.views.policy.skipVoteThreshold,
    },
  };
}

function buildResolvedViews(
  overrides: RuntimeSettingsOverrides,
  secretOverrides: RuntimeSecretOverrides,
  environment: RuntimeSettingsEnvironment,
) {
  const activeChatPlatform = resolveValue(
    overrides.activeChatPlatform,
    environment.activeChatPlatform,
    DEFAULT_RUNTIME_SETTINGS.activeChatPlatform,
  );
  const dingtalkClientId = resolveValue(
    overrides.dingtalk.clientId,
    environment.dingtalk?.clientId,
    DEFAULT_RUNTIME_SETTINGS.dingtalk.clientId,
  );
  const dingtalkClientSecret = resolveValue(
    secretOverrides.dingtalk.clientSecret,
    environment.dingtalk?.clientSecret,
    DEFAULT_RUNTIME_SETTINGS.dingtalk.clientSecret,
  );
  const dingtalkAdminUserIds = resolveValue(
    overrides.dingtalk.adminUserIds,
    environment.dingtalk?.adminUserIds,
    DEFAULT_RUNTIME_SETTINGS.dingtalk.adminUserIds,
  );
  const dingtalkMaxQueuedMessages = resolveValue(
    overrides.dingtalk.maxQueuedMessages,
    environment.dingtalk?.maxQueuedMessages,
    DEFAULT_RUNTIME_SETTINGS.dingtalk.maxQueuedMessages,
  );
  const dingtalkBusyReplyCooldownMs = resolveValue(
    overrides.dingtalk.busyReplyCooldownMs,
    environment.dingtalk?.busyReplyCooldownMs,
    DEFAULT_RUNTIME_SETTINGS.dingtalk.busyReplyCooldownMs,
  );
  const feishuAppId = resolveValue(
    overrides.feishu.appId,
    environment.feishu?.appId,
    DEFAULT_RUNTIME_SETTINGS.feishu.appId,
  );
  const feishuAppSecret = resolveValue(
    secretOverrides.feishu.appSecret,
    environment.feishu?.appSecret,
    DEFAULT_RUNTIME_SETTINGS.feishu.appSecret,
  );
  const feishuAdminUserIds = resolveValue(
    overrides.feishu.adminUserIds,
    environment.feishu?.adminUserIds,
    DEFAULT_RUNTIME_SETTINGS.feishu.adminUserIds,
  );
  const feishuMaxQueuedMessages = resolveValue(
    overrides.feishu.maxQueuedMessages,
    environment.feishu?.maxQueuedMessages,
    DEFAULT_RUNTIME_SETTINGS.feishu.maxQueuedMessages,
  );
  const feishuBusyReplyCooldownMs = resolveValue(
    overrides.feishu.busyReplyCooldownMs,
    environment.feishu?.busyReplyCooldownMs,
    DEFAULT_RUNTIME_SETTINGS.feishu.busyReplyCooldownMs,
  );
  const feishuRequireMention = resolveValue(
    overrides.feishu.requireMention,
    environment.feishu?.requireMention,
    DEFAULT_RUNTIME_SETTINGS.feishu.requireMention,
  );
  const feishuAllowDirectMessages = resolveValue(
    overrides.feishu.allowDirectMessages,
    environment.feishu?.allowDirectMessages,
    DEFAULT_RUNTIME_SETTINGS.feishu.allowDirectMessages,
  );
  const feishuReplyInThread = resolveValue(
    overrides.feishu.replyInThread,
    environment.feishu?.replyInThread,
    DEFAULT_RUNTIME_SETTINGS.feishu.replyInThread,
  );
  const feishuAnnounceNowPlaying = resolveValue(
    overrides.feishu.announceNowPlaying,
    environment.feishu?.announceNowPlaying,
    DEFAULT_RUNTIME_SETTINGS.feishu.announceNowPlaying,
  );
  const feishuAnnounceMentionRequester = resolveValue(
    overrides.feishu.announceMentionRequester,
    environment.feishu?.announceMentionRequester,
    DEFAULT_RUNTIME_SETTINGS.feishu.announceMentionRequester,
  );
  const feishuReactOnReceive = resolveValue(
    overrides.feishu.reactOnReceive,
    environment.feishu?.reactOnReceive,
    DEFAULT_RUNTIME_SETTINGS.feishu.reactOnReceive,
  );
  const wecomBotId = resolveValue(
    overrides.wecom.botId,
    environment.wecom?.botId,
    DEFAULT_RUNTIME_SETTINGS.wecom.botId,
  );
  const wecomSecret = resolveValue(
    secretOverrides.wecom.secret,
    environment.wecom?.secret,
    DEFAULT_RUNTIME_SETTINGS.wecom.secret,
  );
  const wecomAdminUserIds = resolveValue(
    overrides.wecom.adminUserIds,
    environment.wecom?.adminUserIds,
    DEFAULT_RUNTIME_SETTINGS.wecom.adminUserIds,
  );
  const wecomMaxQueuedMessages = resolveValue(
    overrides.wecom.maxQueuedMessages,
    environment.wecom?.maxQueuedMessages,
    DEFAULT_RUNTIME_SETTINGS.wecom.maxQueuedMessages,
  );
  const wecomBusyReplyCooldownMs = resolveValue(
    overrides.wecom.busyReplyCooldownMs,
    environment.wecom?.busyReplyCooldownMs,
    DEFAULT_RUNTIME_SETTINGS.wecom.busyReplyCooldownMs,
  );
  const wecomAllowDirectMessages = resolveValue(
    overrides.wecom.allowDirectMessages,
    environment.wecom?.allowDirectMessages,
    DEFAULT_RUNTIME_SETTINGS.wecom.allowDirectMessages,
  );
  const spotifyClientId = resolveValue(
    overrides.spotify.clientId,
    environment.spotify?.clientId,
    DEFAULT_RUNTIME_SETTINGS.spotify.clientId,
  );
  const spotifyClientSecret = resolveValue(
    secretOverrides.spotify.clientSecret,
    environment.spotify?.clientSecret,
    DEFAULT_RUNTIME_SETTINGS.spotify.clientSecret,
  );
  const spotifyDeviceName = resolveValue(
    overrides.spotify.deviceName,
    environment.spotify?.deviceName,
    DEFAULT_RUNTIME_SETTINGS.spotify.deviceName,
  );
  const spotifyProxyUrl = resolveValue(
    overrides.spotify.proxyUrl,
    environment.spotify?.proxyUrl,
    DEFAULT_RUNTIME_SETTINGS.spotify.proxyUrl,
  );
  const allowExplicit = resolveValue(
    overrides.policy.allowExplicit,
    environment.policy?.allowExplicit,
    DEFAULT_RUNTIME_SETTINGS.policy.allowExplicit,
  );
  const duplicateWindowMinutes = resolveValue(
    overrides.policy.duplicateWindowMinutes,
    environment.policy?.duplicateWindowMinutes,
    DEFAULT_RUNTIME_SETTINGS.policy.duplicateWindowMinutes,
  );
  const searchResultMinutes = resolveValue(
    overrides.policy.searchResultMinutes,
    environment.policy?.searchResultMinutes,
    DEFAULT_RUNTIME_SETTINGS.policy.searchResultMinutes,
  );
  const skipCooldownSeconds = resolveValue(
    overrides.policy.skipCooldownSeconds,
    environment.policy?.skipCooldownSeconds,
    DEFAULT_RUNTIME_SETTINGS.policy.skipCooldownSeconds,
  );
  const skipVoteThreshold = resolveValue(
    overrides.policy.skipVoteThreshold,
    environment.policy?.skipVoteThreshold,
    DEFAULT_RUNTIME_SETTINGS.policy.skipVoteThreshold,
  );

  return {
    settings: {
      activeChatPlatform: activeChatPlatform.value,
      dingtalk: {
        clientId: dingtalkClientId.value,
        clientSecret: dingtalkClientSecret.value,
        adminUserIds: [...dingtalkAdminUserIds.value],
        maxQueuedMessages: dingtalkMaxQueuedMessages.value,
        busyReplyCooldownMs: dingtalkBusyReplyCooldownMs.value,
      },
      feishu: {
        appId: feishuAppId.value,
        appSecret: feishuAppSecret.value,
        adminUserIds: [...feishuAdminUserIds.value],
        maxQueuedMessages: feishuMaxQueuedMessages.value,
        busyReplyCooldownMs: feishuBusyReplyCooldownMs.value,
        requireMention: feishuRequireMention.value,
        allowDirectMessages: feishuAllowDirectMessages.value,
        replyInThread: feishuReplyInThread.value,
        announceNowPlaying: feishuAnnounceNowPlaying.value,
        announceMentionRequester: feishuAnnounceMentionRequester.value,
        reactOnReceive: feishuReactOnReceive.value,
      },
      wecom: {
        botId: wecomBotId.value,
        secret: wecomSecret.value,
        adminUserIds: [...wecomAdminUserIds.value],
        maxQueuedMessages: wecomMaxQueuedMessages.value,
        busyReplyCooldownMs: wecomBusyReplyCooldownMs.value,
        allowDirectMessages: wecomAllowDirectMessages.value,
      },
      spotify: {
        clientId: spotifyClientId.value,
        clientSecret: spotifyClientSecret.value,
        deviceName: spotifyDeviceName.value,
        proxyUrl: spotifyProxyUrl.value,
      },
      policy: {
        allowExplicit: allowExplicit.value,
        duplicateWindowMinutes: duplicateWindowMinutes.value,
        searchResultMinutes: searchResultMinutes.value,
        skipCooldownSeconds: skipCooldownSeconds.value,
        skipVoteThreshold: skipVoteThreshold.value,
      },
    },
    views: {
      activeChatPlatform,
      dingtalk: {
        clientId: dingtalkClientId,
        clientSecret: dingtalkClientSecret,
        adminUserIds: cloneArrayView(dingtalkAdminUserIds),
        maxQueuedMessages: dingtalkMaxQueuedMessages,
        busyReplyCooldownMs: dingtalkBusyReplyCooldownMs,
      },
      feishu: {
        appId: feishuAppId,
        appSecret: feishuAppSecret,
        adminUserIds: cloneArrayView(feishuAdminUserIds),
        maxQueuedMessages: feishuMaxQueuedMessages,
        busyReplyCooldownMs: feishuBusyReplyCooldownMs,
        requireMention: feishuRequireMention,
        allowDirectMessages: feishuAllowDirectMessages,
        replyInThread: feishuReplyInThread,
        announceNowPlaying: feishuAnnounceNowPlaying,
        announceMentionRequester: feishuAnnounceMentionRequester,
        reactOnReceive: feishuReactOnReceive,
      },
      wecom: {
        botId: wecomBotId,
        secret: wecomSecret,
        adminUserIds: cloneArrayView(wecomAdminUserIds),
        maxQueuedMessages: wecomMaxQueuedMessages,
        busyReplyCooldownMs: wecomBusyReplyCooldownMs,
        allowDirectMessages: wecomAllowDirectMessages,
      },
      spotify: {
        clientId: spotifyClientId,
        clientSecret: spotifyClientSecret,
        deviceName: spotifyDeviceName,
        proxyUrl: spotifyProxyUrl,
      },
      policy: {
        allowExplicit,
        duplicateWindowMinutes,
        searchResultMinutes,
        skipCooldownSeconds,
        skipVoteThreshold,
      },
    },
  };
}

function normalizeSettingsPatch(patch: RuntimeSettingsOverridesPatch): RuntimeSettingsOverridesPatch {
  const root = objectAt(patch, "settings");
  assertKnownKeys(
    root,
    ["activeChatPlatform", "dingtalk", "feishu", "wecom", "spotify", "policy"],
    "settings",
  );
  const normalized: RuntimeSettingsOverridesPatch = {};
  if (root.activeChatPlatform !== undefined) {
    normalized.activeChatPlatform = parseOverride(
      root.activeChatPlatform,
      "activeChatPlatform",
      parseChatPlatform,
    );
  }
  if (root.dingtalk !== undefined) {
    const value = objectAt(root.dingtalk, "settings.dingtalk");
    assertKnownKeys(
      value,
      ["clientId", "adminUserIds", "maxQueuedMessages", "busyReplyCooldownMs"],
      "settings.dingtalk",
    );
    normalized.dingtalk = compactPatch({
      clientId: optionalOverride(value.clientId, "dingtalk.clientId", parseIdentifier),
      adminUserIds: optionalOverride(
        value.adminUserIds,
        "dingtalk.adminUserIds",
        parseAdminUserIds,
      ),
      maxQueuedMessages: optionalOverride(
        value.maxQueuedMessages,
        "dingtalk.maxQueuedMessages",
        (entry) => parseInteger(entry, "dingtalk.maxQueuedMessages", 1, 10_000),
      ),
      busyReplyCooldownMs: optionalOverride(
        value.busyReplyCooldownMs,
        "dingtalk.busyReplyCooldownMs",
        (entry) => parseInteger(entry, "dingtalk.busyReplyCooldownMs", 1_000, 3_600_000),
      ),
    });
  }
  if (root.feishu !== undefined) {
    const value = objectAt(root.feishu, "settings.feishu");
    assertKnownKeys(
      value,
      [
        "appId",
        "adminUserIds",
        "maxQueuedMessages",
        "busyReplyCooldownMs",
        "requireMention",
        "allowDirectMessages",
        "replyInThread",
        "announceNowPlaying",
        "announceMentionRequester",
        "reactOnReceive",
      ],
      "settings.feishu",
    );
    normalized.feishu = compactPatch({
      appId: optionalOverride(value.appId, "feishu.appId", parseIdentifier),
      adminUserIds: optionalOverride(
        value.adminUserIds,
        "feishu.adminUserIds",
        parseAdminUserIds,
      ),
      maxQueuedMessages: optionalOverride(
        value.maxQueuedMessages,
        "feishu.maxQueuedMessages",
        (entry) => parseInteger(entry, "feishu.maxQueuedMessages", 1, 10_000),
      ),
      busyReplyCooldownMs: optionalOverride(
        value.busyReplyCooldownMs,
        "feishu.busyReplyCooldownMs",
        (entry) => parseInteger(entry, "feishu.busyReplyCooldownMs", 1_000, 3_600_000),
      ),
      requireMention: optionalOverride(
        value.requireMention,
        "feishu.requireMention",
        (entry) => parseBoolean(entry, "feishu.requireMention"),
      ),
      allowDirectMessages: optionalOverride(
        value.allowDirectMessages,
        "feishu.allowDirectMessages",
        (entry) => parseBoolean(entry, "feishu.allowDirectMessages"),
      ),
      replyInThread: optionalOverride(
        value.replyInThread,
        "feishu.replyInThread",
        (entry) => parseBoolean(entry, "feishu.replyInThread"),
      ),
      announceNowPlaying: optionalOverride(
        value.announceNowPlaying,
        "feishu.announceNowPlaying",
        (entry) => parseBoolean(entry, "feishu.announceNowPlaying"),
      ),
      announceMentionRequester: optionalOverride(
        value.announceMentionRequester,
        "feishu.announceMentionRequester",
        (entry) => parseBoolean(entry, "feishu.announceMentionRequester"),
      ),
      reactOnReceive: optionalOverride(
        value.reactOnReceive,
        "feishu.reactOnReceive",
        (entry) => parseBoolean(entry, "feishu.reactOnReceive"),
      ),
    });
  }
  if (root.wecom !== undefined) {
    const value = objectAt(root.wecom, "settings.wecom");
    assertKnownKeys(
      value,
      [
        "botId",
        "adminUserIds",
        "maxQueuedMessages",
        "busyReplyCooldownMs",
        "allowDirectMessages",
      ],
      "settings.wecom",
    );
    normalized.wecom = compactPatch({
      botId: optionalOverride(value.botId, "wecom.botId", parseIdentifier),
      adminUserIds: optionalOverride(
        value.adminUserIds,
        "wecom.adminUserIds",
        parseAdminUserIds,
      ),
      maxQueuedMessages: optionalOverride(
        value.maxQueuedMessages,
        "wecom.maxQueuedMessages",
        (entry) => parseInteger(entry, "wecom.maxQueuedMessages", 1, 10_000),
      ),
      busyReplyCooldownMs: optionalOverride(
        value.busyReplyCooldownMs,
        "wecom.busyReplyCooldownMs",
        (entry) => parseInteger(entry, "wecom.busyReplyCooldownMs", 1_000, 3_600_000),
      ),
      allowDirectMessages: optionalOverride(
        value.allowDirectMessages,
        "wecom.allowDirectMessages",
        (entry) => parseBoolean(entry, "wecom.allowDirectMessages"),
      ),
    });
  }
  if (root.spotify !== undefined) {
    const value = objectAt(root.spotify, "settings.spotify");
    assertKnownKeys(value, ["clientId", "deviceName", "proxyUrl"], "settings.spotify");
    normalized.spotify = compactPatch({
      clientId: optionalOverride(value.clientId, "spotify.clientId", parseIdentifier),
      deviceName: optionalOverride(value.deviceName, "spotify.deviceName", (entry) =>
        parseNonEmptyString(entry, "spotify.deviceName", 256)),
      proxyUrl: optionalOverride(value.proxyUrl, "spotify.proxyUrl", (entry) =>
        parseProxyUrl(entry, "spotify.proxyUrl")),
    });
  }
  if (root.policy !== undefined) {
    const value = objectAt(root.policy, "settings.policy");
    assertKnownKeys(
      value,
      [
        "allowExplicit",
        "duplicateWindowMinutes",
        "searchResultMinutes",
        "skipCooldownSeconds",
        "skipVoteThreshold",
      ],
      "settings.policy",
    );
    normalized.policy = compactPatch({
      allowExplicit: optionalOverride(value.allowExplicit, "policy.allowExplicit", (entry) =>
        parseBoolean(entry, "policy.allowExplicit")),
      duplicateWindowMinutes: optionalOverride(
        value.duplicateWindowMinutes,
        "policy.duplicateWindowMinutes",
        (entry) => parseInteger(entry, "policy.duplicateWindowMinutes", 0, 7 * 24 * 60),
      ),
      searchResultMinutes: optionalOverride(
        value.searchResultMinutes,
        "policy.searchResultMinutes",
        (entry) => parseInteger(entry, "policy.searchResultMinutes", 1, 60),
      ),
      skipCooldownSeconds: optionalOverride(
        value.skipCooldownSeconds,
        "policy.skipCooldownSeconds",
        (entry) => parseInteger(entry, "policy.skipCooldownSeconds", 0, 300),
      ),
      skipVoteThreshold: optionalOverride(
        value.skipVoteThreshold,
        "policy.skipVoteThreshold",
        (entry) => parseInteger(entry, "policy.skipVoteThreshold", 1, 10),
      ),
    });
  }
  return normalized;
}

function normalizeSecretPatch(patch: RuntimeSecretOverridesPatch): RuntimeSecretOverridesPatch {
  const root = objectAt(patch, "secrets");
  assertKnownKeys(root, ["dingtalk", "feishu", "wecom", "spotify"], "secrets");
  const normalized: RuntimeSecretOverridesPatch = {};
  if (root.dingtalk !== undefined) {
    const value = objectAt(root.dingtalk, "secrets.dingtalk");
    assertKnownKeys(value, ["clientSecret"], "secrets.dingtalk");
    normalized.dingtalk = compactPatch({
      clientSecret: optionalOverride(
        value.clientSecret,
        "dingtalk.clientSecret",
        parseSecret,
      ),
    });
  }
  if (root.feishu !== undefined) {
    const value = objectAt(root.feishu, "secrets.feishu");
    assertKnownKeys(value, ["appSecret"], "secrets.feishu");
    normalized.feishu = compactPatch({
      appSecret: optionalOverride(value.appSecret, "feishu.appSecret", parseSecret),
    });
  }
  if (root.wecom !== undefined) {
    const value = objectAt(root.wecom, "secrets.wecom");
    assertKnownKeys(value, ["secret"], "secrets.wecom");
    normalized.wecom = compactPatch({
      secret: optionalOverride(value.secret, "wecom.secret", parseSecret),
    });
  }
  if (root.spotify !== undefined) {
    const value = objectAt(root.spotify, "secrets.spotify");
    assertKnownKeys(value, ["clientSecret"], "secrets.spotify");
    normalized.spotify = compactPatch({
      clientSecret: optionalOverride(
        value.clientSecret,
        "spotify.clientSecret",
        parseSecret,
      ),
    });
  }
  return normalized;
}

function resolveValue<T>(
  override: RuntimeSettingOverride<T>,
  environmentValue: T | undefined,
  defaultValue: T,
): RuntimeValueView<T> {
  if (override.mode === "replace") {
    return { value: cloneValue(override.value), source: "stored", mode: override.mode };
  }
  if (override.mode === "clear") {
    return { value: cloneValue(defaultValue), source: "cleared", mode: override.mode };
  }
  if (environmentValue !== undefined) {
    return { value: cloneValue(environmentValue), source: "environment", mode: override.mode };
  }
  return { value: cloneValue(defaultValue), source: "default", mode: override.mode };
}

function secretView(value: RuntimeValueView<string | null>): RuntimeSecretView {
  return {
    configured: typeof value.value === "string" && value.value.length > 0,
    source: value.source,
    mode: value.mode,
  };
}

function cloneArrayView<T>(view: RuntimeValueView<readonly T[]>): RuntimeValueView<readonly T[]> {
  return { ...view, value: [...view.value] };
}

function cloneValue<T>(value: T): T {
  return (Array.isArray(value) ? [...value] : value) as T;
}

function inherit<T>(): RuntimeSettingOverride<T> {
  return { mode: "inherit" };
}

function parseOverride<T>(
  value: unknown,
  field: string,
  parseValue: (entry: unknown) => T,
): RuntimeSettingOverride<T> {
  const record = objectAt(value, field);
  const mode = record.mode;
  if (mode === "inherit" || mode === "clear") {
    assertKeys(record, ["mode"], field);
    return { mode };
  }
  if (mode === "replace") {
    assertKeys(record, ["mode", "value"], field);
    if (!Object.hasOwn(record, "value")) {
      throw invalid(field, "replace 模式缺少 value。");
    }
    try {
      return { mode, value: parseValue(record.value) };
    } catch (error) {
      if (error instanceof RuntimeSettingsValidationError && error.field !== field) {
        throw invalid(field, error.message, error);
      }
      throw error;
    }
  }
  throw invalid(field, "mode 必须是 inherit、replace 或 clear。");
}

function optionalOverride<T>(
  value: unknown,
  field: string,
  parseValue: (entry: unknown) => T,
): RuntimeSettingOverride<T> | undefined {
  return value === undefined ? undefined : parseOverride(value, field, parseValue);
}

function parseChatPlatform(value: unknown): ChatPlatform {
  if (value === "dingtalk" || value === "feishu" || value === "wecom") return value;
  throw invalid("activeChatPlatform", "必须是 dingtalk、feishu 或 wecom。");
}

function parseIdentifier(value: unknown): string {
  return parseNonEmptyString(value, "identifier", 512);
}

function parseSecret(value: unknown): string {
  return parseNonEmptyString(value, "secret", 16_384);
}

function parseNonEmptyString(value: unknown, field: string, maximumLength: number): string {
  if (typeof value !== "string") throw invalid(field, "必须是字符串。");
  const normalized = value.trim();
  if (!normalized) throw invalid(field, "不能为空；如需清空请使用 clear 模式。");
  if (normalized.length > maximumLength) {
    throw invalid(field, `长度不能超过 ${maximumLength} 个字符。`);
  }
  return normalized;
}

function parseAdminUserIds(value: unknown): readonly string[] {
  if (!Array.isArray(value)) throw invalid("adminUserIds", "必须是字符串数组。");
  if (value.length > 1_000) throw invalid("adminUserIds", "最多允许 1000 个管理员 ID。");
  const ids = value.map((entry) => parseNonEmptyString(entry, "adminUserIds", 512));
  return [...new Set(ids)];
}

function parseInteger(value: unknown, field: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw invalid(field, `必须是 ${minimum} 到 ${maximum} 之间的整数。`);
  }
  return value as number;
}

function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw invalid(field, "必须是布尔值。");
  return value;
}

function parseProxyUrl(value: unknown, field: string): string {
  const normalized = parseNonEmptyString(value, field, 2_048);
  let url: URL;
  try {
    url = new URL(normalized);
  } catch (error) {
    throw invalid(field, "必须是合法 URL。", error);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    throw invalid(field, "必须是 http:// 或 https:// 代理地址。");
  }
  if (url.username || url.password) {
    throw invalid(field, "不能在地址中包含账号或密码。");
  }
  return url.toString();
}

function compactEnvironment(value: RuntimeSettingsEnvironment): RuntimeSettingsEnvironment {
  return {
    ...(value.activeChatPlatform !== undefined
      ? { activeChatPlatform: value.activeChatPlatform }
      : {}),
    dingtalk: compactPatch(value.dingtalk ?? {}),
    feishu: compactPatch(value.feishu ?? {}),
    wecom: compactPatch(value.wecom ?? {}),
    spotify: compactPatch(value.spotify ?? {}),
    policy: compactPatch(value.policy ?? {}),
  };
}

function compactPatch<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as T;
}

function optionalString(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized || undefined;
}

function optionalCsv(value: string | undefined): readonly string[] | undefined {
  const normalized = optionalString(value);
  if (!normalized) return undefined;
  return [...new Set(normalized.split(",").map((entry) => entry.trim()).filter(Boolean))];
}

function optionalInteger(
  raw: string | undefined,
  field: string,
  minimum: number,
  maximum: number,
): number | undefined {
  const value = optionalString(raw);
  if (value === undefined) return undefined;
  return parseInteger(Number(value), field, minimum, maximum);
}

function optionalSecondsAsMilliseconds(
  raw: string | undefined,
  field: string,
): number | undefined {
  const seconds = optionalInteger(raw, field, 1, 3_600);
  return seconds === undefined ? undefined : seconds * 1_000;
}

function optionalBoolean(raw: string | undefined, field: string): boolean | undefined {
  const value = optionalString(raw)?.toLowerCase();
  if (value === undefined) return undefined;
  if (["true", "1", "yes", "on"].includes(value)) return true;
  if (["false", "0", "no", "off"].includes(value)) return false;
  throw invalid(field, "必须是 true 或 false。");
}

function optionalProxyUrl(raw: string | undefined, field: string): string | undefined {
  const value = optionalString(raw);
  return value === undefined ? undefined : parseProxyUrl(value, field);
}

function readActivePlatform(
  raw: string | undefined,
  hasDingTalkCredentials: boolean,
  hasFeishuCredentials: boolean,
  hasWecomCredentials = false,
): ChatPlatform | undefined {
  const value = optionalString(raw)?.toLowerCase();
  if (value !== undefined) return parseChatPlatform(value);
  if (hasFeishuCredentials) return "feishu";
  if (hasWecomCredentials) return "wecom";
  if (hasDingTalkCredentials) return "dingtalk";
  return undefined;
}

function objectAt(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalid(field, "必须是对象。");
  }
  return value as Record<string, unknown>;
}

function assertKeys(record: Record<string, unknown>, keys: readonly string[], field: string): void {
  assertKnownKeys(record, keys, field);
  const missingKey = keys.find((key) => !Object.hasOwn(record, key));
  if (missingKey) throw invalid(`${field}.${missingKey}`, "缺少该字段。");
}

function assertKnownKeys(
  record: Record<string, unknown>,
  keys: readonly string[],
  field: string,
): void {
  const allowed = new Set(keys);
  const unknownKey = Object.keys(record).find((key) => !allowed.has(key));
  if (unknownKey) throw invalid(`${field}.${unknownKey}`, "不支持该字段。");
}

function invalid(field: string, message: string, cause?: unknown): RuntimeSettingsValidationError {
  return new RuntimeSettingsValidationError(
    `${field}：${message}`,
    field,
    cause === undefined ? undefined : { cause },
  );
}
