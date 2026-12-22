import type { ChatPlatform } from "./chat-platform.js";
import {
  ChatPlatformRuntime,
  type ChatPlatformRuntimeConfiguration,
  type ChatPlatformStatusView,
} from "./chat-platform-runtime.js";
import {
  type RuntimeSecretOverridesPatch,
  type RuntimeSettingOverride,
  type RuntimeSettings,
  type RuntimeSettingsEnvironment,
  type RuntimeSettingsOverridesPatch,
  type RuntimeSettingsView,
  runtimeSettingsEnvironmentFromProcessEnv,
} from "./runtime-settings.js";
import {
  SettingsRevisionConflictError,
  SettingsStore,
} from "./settings-store.js";

export type AdminSecretField =
  | "dingtalk.clientSecret"
  | "feishu.appSecret"
  | "wecom.secret"
  | "spotify.clientSecret";

export type AdminSecretSource = "environment" | "web" | "unset";

export interface AdminSecretDescriptor {
  configured: boolean;
  source: AdminSecretSource;
  environmentConfigured: boolean;
}

export type AdminSecretOperation =
  | { mode: "keep" }
  | { mode: "replace"; value: string }
  | { mode: "inherit" }
  | { mode: "clear" };

export interface AdminEditableSettings {
  activeChatPlatform: ChatPlatform;
  feishu: {
    appId: string;
    requireMention: boolean;
    allowDirectMessages: boolean;
    adminOpenIds: string[];
    replyInThread?: boolean;
    announceNowPlaying?: boolean;
    announceMentionRequester?: boolean;
    reactOnReceive?: boolean;
  };
  dingtalk: {
    clientId: string;
    adminIds: string[];
    queueLimit: number;
    busyCooldownSeconds: number;
  };
  wecom?: {
    botId: string;
    allowDirectMessages: boolean;
    adminUserIds: string[];
  };
  spotify: {
    clientId: string;
    deviceName: string;
    proxyUrl: string;
  };
  requestPolicy: {
    allowExplicit: boolean;
    deduplicateWindowMinutes: number;
    searchSessionMinutes: number;
    skipCooldownSeconds?: number;
    skipVoteThreshold?: number;
  };
}

export interface AdminSettingsResponse {
  schemaVersion: 1;
  revision: number;
  settings: AdminEditableSettings;
  secrets: Partial<Record<AdminSecretField, AdminSecretDescriptor>>;
  platforms: Array<{
    platform: ChatPlatform;
    active: boolean;
    connected: boolean;
    reconnecting: boolean;
    message: string | null;
  }>;
  bootstrap: {
    host: string;
    port: number;
    dataDir: string;
    logDir: string;
  };
  runtime: {
    appVersion: string;
    nodeVersion: string;
    uptimeSeconds: number;
    environment: string;
  };
  runtimeApplication?: {
    status: "applied" | "restart_required";
    message: string | null;
  };
  spotifyAuthorized: boolean;
}

export interface AdminSettingsServiceOptions {
  settingsStore: SettingsStore;
  chatRuntime: ChatPlatformRuntime;
  environment?: RuntimeSettingsEnvironment;
  applyRuntimeSettings: (settings: RuntimeSettings) => void | Promise<void>;
  isSpotifyAuthorized: () => boolean;
  bootstrap: AdminSettingsResponse["bootstrap"];
  runtime: {
    appVersion: string;
    startedAt: string;
    environment?: string;
  };
  logger?: {
    warn(event: { eventCode: string; errorCode: string }): void;
  };
  now?: () => number;
}

export class AdminSettingsRequestError extends Error {
  constructor(
    message: string,
    readonly code = "INVALID_ADMIN_SETTINGS",
    readonly status = 400,
  ) {
    super(message);
    this.name = "AdminSettingsRequestError";
  }
}

export class AdminSettingsService {
  private readonly settingsStore: SettingsStore;
  private readonly chatRuntime: ChatPlatformRuntime;
  private readonly environment: RuntimeSettingsEnvironment;
  private readonly now: () => number;
  private operationTail: Promise<unknown> = Promise.resolve();
  private runtimeApplication: NonNullable<AdminSettingsResponse["runtimeApplication"]> = {
    status: "applied",
    message: null,
  };

  constructor(private readonly options: AdminSettingsServiceOptions) {
    this.settingsStore = options.settingsStore;
    this.chatRuntime = options.chatRuntime;
    this.environment = options.environment ?? runtimeSettingsEnvironmentFromProcessEnv();
    this.now = options.now ?? Date.now;
  }

  getSettings(): Promise<AdminSettingsResponse> {
    return this.serialized(() => this.response());
  }

  updateSettings(value: unknown): Promise<AdminSettingsResponse> {
    return this.serialized(async () => {
      const request = parseUpdateRequest(value);
      await this.settingsStore.update({
        expectedRevision: request.revision,
        settings: settingsPatchFor(request.settings),
        secrets: secretPatchFor(request.secrets),
      });
      const resolved = await this.settingsStore.resolveForRuntime();
      try {
        await this.options.applyRuntimeSettings(resolved);
        this.runtimeApplication = { status: "applied", message: null };
      } catch (error) {
        this.runtimeApplication = {
          status: "restart_required",
          message: "设置已经安全保存，但部分运行配置未能即时应用；请重启服务后生效。",
        };
        this.options.logger?.warn({
          eventCode: "ADMIN_SETTINGS_RUNTIME_APPLY_FAILED",
          errorCode: safeErrorCode(error),
        });
      }
      return this.response();
    });
  }

  testChatPlatform(
    platform: ChatPlatform,
    value: unknown,
  ): Promise<{ ok: true; message: string }> {
    return this.serialized(async () => {
      const request = parseTestRequest(value);
      const current = await this.settingsStore.resolveForRuntime();
      const candidate = candidateRuntimeSettings(
        current,
        request.settings,
        request.secrets,
        this.environment,
      );
      try {
        await this.chatRuntime.test(platform, chatConfiguration(candidate));
      } catch {
        throw new AdminSettingsRequestError(
          `${platformLabel(platform)}连接测试失败，请检查 App ID、App Secret、应用权限和网络。`,
          "CHAT_PLATFORM_TEST_FAILED",
          502,
        );
      }
      return {
        ok: true,
        message: `${platformLabel(platform)}凭据验证成功，长连接可以建立。`,
      };
    });
  }

  activateChatPlatform(
    platform: ChatPlatform,
    value: unknown,
  ): Promise<AdminSettingsResponse> {
    return this.serialized(async () => {
      const request = exactObject(value, ["revision"], "启用平台请求");
      const revision = safeInteger(request.revision, "revision", 0, Number.MAX_SAFE_INTEGER);
      const view = await this.settingsStore.getView();
      if (revision !== view.revision) {
        throw new SettingsRevisionConflictError(revision, view.revision);
      }
      const resolved = await this.settingsStore.resolveForRuntime();
      if (resolved.activeChatPlatform !== platform) {
        throw new AdminSettingsRequestError(
          `当前保存的目标平台不是${platformLabel(platform)}，请刷新设置后重试。`,
          "CHAT_PLATFORM_SELECTION_MISMATCH",
          409,
        );
      }
      try {
        await this.chatRuntime.activate(platform, chatConfiguration(resolved));
      } catch {
        throw new AdminSettingsRequestError(
          `${platformLabel(platform)}无法启用；原聊天平台仍保持运行。请检查凭据、权限和网络。`,
          "CHAT_PLATFORM_ACTIVATION_FAILED",
          502,
        );
      }
      return this.response();
    });
  }

  activateConfiguredPlatform(): Promise<void> {
    return this.serialized(async () => {
      const resolved = await this.settingsStore.resolveForRuntime();
      await this.chatRuntime.activateConfigured(chatConfiguration(resolved));
    });
  }

  private async response(): Promise<AdminSettingsResponse> {
    const [view, resolved] = await Promise.all([
      this.settingsStore.getView(),
      this.settingsStore.resolveForRuntime(),
    ]);
    const platforms = this.chatRuntime.getPlatformStates(chatConfiguration(resolved));
    const startedAt = Date.parse(this.options.runtime.startedAt);
    return {
      schemaVersion: 1,
      revision: view.revision,
      settings: editableSettingsFrom(view),
      secrets: {
        "dingtalk.clientSecret": secretDescriptor(
          view.dingtalk.clientSecret,
          this.environment.dingtalk?.clientSecret,
        ),
        "feishu.appSecret": secretDescriptor(
          view.feishu.appSecret,
          this.environment.feishu?.appSecret,
        ),
        "wecom.secret": secretDescriptor(
          view.wecom.secret,
          this.environment.wecom?.secret,
        ),
        "spotify.clientSecret": secretDescriptor(
          view.spotify.clientSecret,
          this.environment.spotify?.clientSecret,
        ),
      },
      platforms: platforms.map(platformResponse),
      bootstrap: { ...this.options.bootstrap },
      runtime: {
        appVersion: this.options.runtime.appVersion,
        nodeVersion: process.versions.node,
        uptimeSeconds: Number.isFinite(startedAt)
          ? Math.max(0, Math.floor((this.now() - startedAt) / 1_000))
          : 0,
        environment: this.options.runtime.environment ?? process.env.NODE_ENV ?? "production",
      },
      runtimeApplication: { ...this.runtimeApplication },
      spotifyAuthorized: this.options.isSpotifyAuthorized(),
    };
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.operationTail.then(operation, operation);
    this.operationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

interface ParsedAdminUpdate {
  revision: number;
  settings: AdminEditableSettings;
  secrets: Partial<Record<AdminSecretField, AdminSecretOperation>>;
}

function parseUpdateRequest(value: unknown): ParsedAdminUpdate {
  const record = exactObject(value, ["revision", "settings", "secrets"], "管理设置请求");
  return {
    revision: safeInteger(record.revision, "revision", 0, Number.MAX_SAFE_INTEGER),
    settings: parseEditableSettings(record.settings),
    secrets: parseSecretOperations(record.secrets),
  };
}

function parseTestRequest(value: unknown): Omit<ParsedAdminUpdate, "revision"> {
  const record = exactObject(value, ["settings", "secrets"], "平台测试请求");
  return {
    settings: parseEditableSettings(record.settings),
    secrets: parseSecretOperations(record.secrets),
  };
}

function parseEditableSettings(value: unknown): AdminEditableSettings {
  const root = objectValue(value, "settings");
  const allowedRoot = new Set(["activeChatPlatform", "feishu", "dingtalk", "wecom", "spotify", "requestPolicy"]);
  for (const key of Object.keys(root)) {
    if (!allowedRoot.has(key)) {
      throw new AdminSettingsRequestError(`settings 字段不完整或包含未知字段。`);
    }
  }
  for (const requiredKey of ["activeChatPlatform", "feishu", "dingtalk", "spotify", "requestPolicy"]) {
    if (!(requiredKey in root)) {
      throw new AdminSettingsRequestError(`settings 字段不完整或包含未知字段。`);
    }
  }
  const activeChatPlatform = chatPlatform(root.activeChatPlatform, "activeChatPlatform");
  const feishu = objectWithOptionalKeys(
    root.feishu,
    ["appId", "requireMention", "allowDirectMessages", "adminOpenIds"],
    ["replyInThread", "announceNowPlaying", "announceMentionRequester", "reactOnReceive"],
    "feishu",
  );
  const dingtalk = exactObject(
    root.dingtalk,
    ["clientId", "adminIds", "queueLimit", "busyCooldownSeconds"],
    "dingtalk",
  );
  const wecom = root.wecom === undefined
    ? undefined
    : exactObject(
        root.wecom,
        ["botId", "allowDirectMessages", "adminUserIds"],
        "wecom",
      );
  const spotify = exactObject(
    root.spotify,
    ["clientId", "deviceName", "proxyUrl"],
    "spotify",
  );
  const requestPolicy = objectWithOptionalKeys(
    root.requestPolicy,
    ["allowExplicit", "deduplicateWindowMinutes", "searchSessionMinutes"],
    ["skipCooldownSeconds", "skipVoteThreshold"],
    "requestPolicy",
  );

  return {
    activeChatPlatform,
    feishu: {
      appId: boundedString(feishu.appId, "feishu.appId", 512),
      requireMention: booleanValue(feishu.requireMention, "feishu.requireMention"),
      allowDirectMessages: booleanValue(
        feishu.allowDirectMessages,
        "feishu.allowDirectMessages",
      ),
      adminOpenIds: identifierList(feishu.adminOpenIds, "feishu.adminOpenIds"),
      ...(feishu.replyInThread !== undefined
        ? { replyInThread: booleanValue(feishu.replyInThread, "feishu.replyInThread") }
        : {}),
      ...(feishu.announceNowPlaying !== undefined
        ? { announceNowPlaying: booleanValue(feishu.announceNowPlaying, "feishu.announceNowPlaying") }
        : {}),
      ...(feishu.announceMentionRequester !== undefined
        ? {
            announceMentionRequester: booleanValue(
              feishu.announceMentionRequester,
              "feishu.announceMentionRequester",
            ),
          }
        : {}),
      ...(feishu.reactOnReceive !== undefined
        ? { reactOnReceive: booleanValue(feishu.reactOnReceive, "feishu.reactOnReceive") }
        : {}),
    },
    dingtalk: {
      clientId: boundedString(dingtalk.clientId, "dingtalk.clientId", 512),
      adminIds: identifierList(dingtalk.adminIds, "dingtalk.adminIds"),
      queueLimit: safeInteger(dingtalk.queueLimit, "dingtalk.queueLimit", 1, 10_000),
      busyCooldownSeconds: safeInteger(
        dingtalk.busyCooldownSeconds,
        "dingtalk.busyCooldownSeconds",
        1,
        3_600,
      ),
    },
    ...(wecom
      ? {
          wecom: {
            botId: boundedString(wecom.botId, "wecom.botId", 512),
            allowDirectMessages: booleanValue(
              wecom.allowDirectMessages,
              "wecom.allowDirectMessages",
            ),
            adminUserIds: identifierList(wecom.adminUserIds, "wecom.adminUserIds"),
          },
        }
      : {}),
    spotify: {
      clientId: boundedString(spotify.clientId, "spotify.clientId", 512),
      deviceName: boundedString(spotify.deviceName, "spotify.deviceName", 256),
      proxyUrl: validatedProxyUrl(spotify.proxyUrl),
    },
    requestPolicy: {
      allowExplicit: booleanValue(requestPolicy.allowExplicit, "requestPolicy.allowExplicit"),
      deduplicateWindowMinutes: safeInteger(
        requestPolicy.deduplicateWindowMinutes,
        "requestPolicy.deduplicateWindowMinutes",
        0,
        7 * 24 * 60,
      ),
      searchSessionMinutes: safeInteger(
        requestPolicy.searchSessionMinutes,
        "requestPolicy.searchSessionMinutes",
        1,
        60,
      ),
      ...(requestPolicy.skipCooldownSeconds !== undefined
        ? {
            skipCooldownSeconds: safeInteger(
              requestPolicy.skipCooldownSeconds,
              "requestPolicy.skipCooldownSeconds",
              0,
              300,
            ),
          }
        : {}),
      ...(requestPolicy.skipVoteThreshold !== undefined
        ? {
            skipVoteThreshold: safeInteger(
              requestPolicy.skipVoteThreshold,
              "requestPolicy.skipVoteThreshold",
              1,
              10,
            ),
          }
        : {}),
    },
  };
}

function parseSecretOperations(
  value: unknown,
): Partial<Record<AdminSecretField, AdminSecretOperation>> {
  const record = objectValue(value, "secrets");
  const allowed: AdminSecretField[] = [
    "dingtalk.clientSecret",
    "feishu.appSecret",
    "wecom.secret",
    "spotify.clientSecret",
  ];
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key as AdminSecretField)) {
      throw new AdminSettingsRequestError(`secrets 包含未知字段 ${key}。`);
    }
  }
  const result: Partial<Record<AdminSecretField, AdminSecretOperation>> = {};
  for (const field of allowed) {
    if (!(field in record)) continue;
    const operation = objectValue(record[field], `secrets.${field}`);
    const mode = operation.mode;
    if (mode === "keep" || mode === "inherit" || mode === "clear") {
      assertExactKeys(operation, ["mode"], `secrets.${field}`);
      result[field] = { mode };
      continue;
    }
    if (mode === "replace") {
      assertExactKeys(operation, ["mode", "value"], `secrets.${field}`);
      const secret = boundedString(operation.value, `secrets.${field}.value`, 4_096);
      if (!secret) {
        throw new AdminSettingsRequestError(`${field} 的新密钥不能为空。`);
      }
      result[field] = { mode, value: secret };
      continue;
    }
    throw new AdminSettingsRequestError(`${field} 的密钥操作无效。`);
  }
  return result;
}

function settingsPatchFor(settings: AdminEditableSettings): RuntimeSettingsOverridesPatch {
  return {
    activeChatPlatform: replace(settings.activeChatPlatform),
    dingtalk: {
      clientId: optionalStringOverride(settings.dingtalk.clientId),
      adminUserIds: replace(settings.dingtalk.adminIds),
      maxQueuedMessages: replace(settings.dingtalk.queueLimit),
      busyReplyCooldownMs: replace(settings.dingtalk.busyCooldownSeconds * 1_000),
    },
    feishu: {
      appId: optionalStringOverride(settings.feishu.appId),
      adminUserIds: replace(settings.feishu.adminOpenIds),
      requireMention: replace(settings.feishu.requireMention),
      allowDirectMessages: replace(settings.feishu.allowDirectMessages),
      ...(settings.feishu.replyInThread !== undefined
        ? { replyInThread: replace(settings.feishu.replyInThread) }
        : {}),
      ...(settings.feishu.announceNowPlaying !== undefined
        ? { announceNowPlaying: replace(settings.feishu.announceNowPlaying) }
        : {}),
      ...(settings.feishu.announceMentionRequester !== undefined
        ? { announceMentionRequester: replace(settings.feishu.announceMentionRequester) }
        : {}),
      ...(settings.feishu.reactOnReceive !== undefined
        ? { reactOnReceive: replace(settings.feishu.reactOnReceive) }
        : {}),
    },
    ...(settings.wecom
      ? {
          wecom: {
            botId: optionalStringOverride(settings.wecom.botId),
            adminUserIds: replace(settings.wecom.adminUserIds),
            allowDirectMessages: replace(settings.wecom.allowDirectMessages),
          },
        }
      : {}),
    spotify: {
      clientId: optionalStringOverride(settings.spotify.clientId),
      deviceName: optionalStringOverride(settings.spotify.deviceName),
      proxyUrl: optionalStringOverride(settings.spotify.proxyUrl),
    },
    policy: {
      allowExplicit: replace(settings.requestPolicy.allowExplicit),
      duplicateWindowMinutes: replace(settings.requestPolicy.deduplicateWindowMinutes),
      searchResultMinutes: replace(settings.requestPolicy.searchSessionMinutes),
      ...(settings.requestPolicy.skipCooldownSeconds !== undefined
        ? { skipCooldownSeconds: replace(settings.requestPolicy.skipCooldownSeconds) }
        : {}),
      ...(settings.requestPolicy.skipVoteThreshold !== undefined
        ? { skipVoteThreshold: replace(settings.requestPolicy.skipVoteThreshold) }
        : {}),
    },
  };
}

function secretPatchFor(
  operations: Partial<Record<AdminSecretField, AdminSecretOperation>>,
): RuntimeSecretOverridesPatch | undefined {
  const patch: RuntimeSecretOverridesPatch = {};
  applySecretOperation(patch, "dingtalk", "clientSecret", operations["dingtalk.clientSecret"]);
  applySecretOperation(patch, "feishu", "appSecret", operations["feishu.appSecret"]);
  applySecretOperation(patch, "wecom", "secret", operations["wecom.secret"]);
  applySecretOperation(patch, "spotify", "clientSecret", operations["spotify.clientSecret"]);
  return Object.keys(patch).length > 0 ? patch : undefined;
}

function applySecretOperation<
  Section extends keyof RuntimeSecretOverridesPatch,
  Key extends keyof NonNullable<RuntimeSecretOverridesPatch[Section]>,
>(
  patch: RuntimeSecretOverridesPatch,
  section: Section,
  key: Key,
  operation: AdminSecretOperation | undefined,
): void {
  if (!operation || operation.mode === "keep") return;
  const sectionPatch = (patch[section] ?? {}) as Record<Key, RuntimeSettingOverride<string>>;
  sectionPatch[key] = operation.mode === "replace"
    ? { mode: "replace", value: operation.value.trim() }
    : { mode: operation.mode };
  (patch as Record<Section, typeof sectionPatch>)[section] = sectionPatch;
}

function candidateRuntimeSettings(
  current: RuntimeSettings,
  settings: AdminEditableSettings,
  secrets: Partial<Record<AdminSecretField, AdminSecretOperation>>,
  environment: RuntimeSettingsEnvironment,
): RuntimeSettings {
  return {
    activeChatPlatform: settings.activeChatPlatform,
    dingtalk: {
      clientId: settings.dingtalk.clientId || null,
      clientSecret: candidateSecret(
        secrets["dingtalk.clientSecret"],
        current.dingtalk.clientSecret,
        environment.dingtalk?.clientSecret,
      ),
      adminUserIds: settings.dingtalk.adminIds,
      maxQueuedMessages: settings.dingtalk.queueLimit,
      busyReplyCooldownMs: settings.dingtalk.busyCooldownSeconds * 1_000,
    },
    feishu: {
      appId: settings.feishu.appId || null,
      appSecret: candidateSecret(
        secrets["feishu.appSecret"],
        current.feishu.appSecret,
        environment.feishu?.appSecret,
      ),
      adminUserIds: settings.feishu.adminOpenIds,
      maxQueuedMessages: current.feishu.maxQueuedMessages,
      busyReplyCooldownMs: current.feishu.busyReplyCooldownMs,
      requireMention: settings.feishu.requireMention,
      allowDirectMessages: settings.feishu.allowDirectMessages,
      replyInThread: settings.feishu.replyInThread ?? current.feishu.replyInThread,
      announceNowPlaying: settings.feishu.announceNowPlaying ?? current.feishu.announceNowPlaying,
      announceMentionRequester: settings.feishu.announceMentionRequester
        ?? current.feishu.announceMentionRequester,
      reactOnReceive: settings.feishu.reactOnReceive ?? current.feishu.reactOnReceive,
    },
    wecom: {
      botId: settings.wecom ? (settings.wecom.botId || null) : current.wecom.botId,
      secret: candidateSecret(
        secrets["wecom.secret"],
        current.wecom.secret,
        environment.wecom?.secret,
      ),
      adminUserIds: settings.wecom ? settings.wecom.adminUserIds : current.wecom.adminUserIds,
      maxQueuedMessages: current.wecom.maxQueuedMessages,
      busyReplyCooldownMs: current.wecom.busyReplyCooldownMs,
      allowDirectMessages: settings.wecom
        ? settings.wecom.allowDirectMessages
        : current.wecom.allowDirectMessages,
    },
    spotify: {
      clientId: settings.spotify.clientId || null,
      clientSecret: candidateSecret(
        secrets["spotify.clientSecret"],
        current.spotify.clientSecret,
        environment.spotify?.clientSecret,
      ),
      deviceName: settings.spotify.deviceName || null,
      proxyUrl: settings.spotify.proxyUrl || null,
    },
    policy: {
      allowExplicit: settings.requestPolicy.allowExplicit,
      duplicateWindowMinutes: settings.requestPolicy.deduplicateWindowMinutes,
      searchResultMinutes: settings.requestPolicy.searchSessionMinutes,
      skipCooldownSeconds: settings.requestPolicy.skipCooldownSeconds
        ?? current.policy.skipCooldownSeconds,
      skipVoteThreshold: settings.requestPolicy.skipVoteThreshold
        ?? current.policy.skipVoteThreshold,
    },
  };
}

function candidateSecret(
  operation: AdminSecretOperation | undefined,
  current: string | null,
  environmentValue: string | null | undefined,
): string | null {
  if (!operation || operation.mode === "keep") return current;
  if (operation.mode === "replace") return operation.value.trim();
  if (operation.mode === "inherit") return environmentValue?.trim() || null;
  return null;
}

export function chatConfiguration(
  settings: RuntimeSettings,
): ChatPlatformRuntimeConfiguration {
  return {
    activeChatPlatform: settings.activeChatPlatform,
    dingtalk: {
      clientId: settings.dingtalk.clientId,
      clientSecret: settings.dingtalk.clientSecret,
      maxQueuedMessages: settings.dingtalk.maxQueuedMessages,
      busyReplyCooldownMs: settings.dingtalk.busyReplyCooldownMs,
    },
    feishu: {
      appId: settings.feishu.appId,
      appSecret: settings.feishu.appSecret,
      maxQueuedMessages: settings.feishu.maxQueuedMessages,
      busyReplyCooldownMs: settings.feishu.busyReplyCooldownMs,
      requireMention: settings.feishu.requireMention,
      allowDirectMessages: settings.feishu.allowDirectMessages,
      replyInThread: settings.feishu.replyInThread,
      reactOnReceive: settings.feishu.reactOnReceive,
    },
    wecom: {
      botId: settings.wecom.botId,
      secret: settings.wecom.secret,
      maxQueuedMessages: settings.wecom.maxQueuedMessages,
      busyReplyCooldownMs: settings.wecom.busyReplyCooldownMs,
      allowDirectMessages: settings.wecom.allowDirectMessages,
    },
  };
}

function editableSettingsFrom(view: RuntimeSettingsView): AdminEditableSettings {
  return {
    activeChatPlatform: view.activeChatPlatform.value ?? "dingtalk",
    feishu: {
      appId: view.feishu.appId.value ?? "",
      requireMention: view.feishu.requireMention.value,
      allowDirectMessages: view.feishu.allowDirectMessages.value,
      adminOpenIds: [...view.feishu.adminUserIds.value],
      replyInThread: view.feishu.replyInThread.value,
      announceNowPlaying: view.feishu.announceNowPlaying.value,
      announceMentionRequester: view.feishu.announceMentionRequester.value,
      reactOnReceive: view.feishu.reactOnReceive.value,
    },
    dingtalk: {
      clientId: view.dingtalk.clientId.value ?? "",
      adminIds: [...view.dingtalk.adminUserIds.value],
      queueLimit: view.dingtalk.maxQueuedMessages.value,
      busyCooldownSeconds: Math.round(view.dingtalk.busyReplyCooldownMs.value / 1_000),
    },
    wecom: {
      botId: view.wecom.botId.value ?? "",
      allowDirectMessages: view.wecom.allowDirectMessages.value,
      adminUserIds: [...view.wecom.adminUserIds.value],
    },
    spotify: {
      clientId: view.spotify.clientId.value ?? "",
      deviceName: view.spotify.deviceName.value ?? "",
      proxyUrl: view.spotify.proxyUrl.value ?? "",
    },
    requestPolicy: {
      allowExplicit: view.policy.allowExplicit.value,
      deduplicateWindowMinutes: view.policy.duplicateWindowMinutes.value,
      searchSessionMinutes: view.policy.searchResultMinutes.value,
      skipCooldownSeconds: view.policy.skipCooldownSeconds.value,
      skipVoteThreshold: view.policy.skipVoteThreshold.value,
    },
  };
}

function secretDescriptor(
  view: { configured: boolean; source: string },
  environmentValue: string | null | undefined,
): AdminSecretDescriptor {
  return {
    configured: view.configured,
    environmentConfigured: Boolean(environmentValue?.trim()),
    source: view.source === "environment"
      ? "environment"
      : view.source === "stored"
        ? "web"
        : "unset",
  };
}

function platformResponse(
  status: ChatPlatformStatusView,
): AdminSettingsResponse["platforms"][number] {
  const label = platformLabel(status.platform);
  const message = !status.configured
    ? `${label}尚未配置`
    : status.reconnecting
      ? `${label}正在重连`
      : status.connected
        ? `${label}已连接`
        : status.active
          ? `${label}未连接`
          : `${label}已配置 · 未启用`;
  return {
    platform: status.platform,
    active: status.active,
    connected: status.connected,
    reconnecting: status.reconnecting,
    message,
  };
}

function validatedProxyUrl(value: unknown): string {
  const raw = boundedString(value, "spotify.proxyUrl", 2_048);
  if (!raw) return "";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AdminSettingsRequestError("Spotify 代理地址不是合法 URL。");
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    throw new AdminSettingsRequestError("Spotify 代理必须使用 http:// 或 https://。");
  }
  if (url.username || url.password) {
    throw new AdminSettingsRequestError("Web 管理的代理地址不能包含用户名或密码。");
  }
  return url.toString();
}

function identifierList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length > 1_000) {
    throw new AdminSettingsRequestError(`${field} 必须是最多 1000 项的数组。`);
  }
  const values = value.map((entry, index) => boundedString(entry, `${field}[${index}]`, 256));
  if (values.some((entry) => !entry)) {
    throw new AdminSettingsRequestError(`${field} 不能包含空值。`);
  }
  return [...new Set(values)];
}

function exactObject(
  value: unknown,
  keys: readonly string[],
  field: string,
): Record<string, unknown> {
  const record = objectValue(value, field);
  assertExactKeys(record, keys, field);
  return record;
}

function objectWithOptionalKeys(
  value: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
  field: string,
): Record<string, unknown> {
  const record = objectValue(value, field);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new AdminSettingsRequestError(`${field} 字段不完整或包含未知字段。`);
    }
  }
  for (const key of requiredKeys) {
    if (!Object.hasOwn(record, key)) {
      throw new AdminSettingsRequestError(`${field} 字段不完整或包含未知字段。`);
    }
  }
  return record;
}

function objectValue(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AdminSettingsRequestError(`${field} 必须是 JSON 对象。`);
  }
  return value as Record<string, unknown>;
}

function assertExactKeys(
  record: Record<string, unknown>,
  keys: readonly string[],
  field: string,
): void {
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new AdminSettingsRequestError(`${field} 字段不完整或包含未知字段。`);
  }
}

function boundedString(value: unknown, field: string, maximum: number): string {
  if (typeof value !== "string") {
    throw new AdminSettingsRequestError(`${field} 必须是字符串。`);
  }
  const normalized = value.trim();
  if (normalized.length > maximum) {
    throw new AdminSettingsRequestError(`${field} 长度不能超过 ${maximum}。`);
  }
  return normalized;
}

function safeInteger(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new AdminSettingsRequestError(`${field} 必须是 ${minimum} 到 ${maximum} 之间的整数。`);
  }
  return value as number;
}

function booleanValue(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new AdminSettingsRequestError(`${field} 必须是布尔值。`);
  }
  return value;
}

function chatPlatform(value: unknown, field: string): ChatPlatform {
  if (value === "dingtalk" || value === "feishu" || value === "wecom") return value;
  throw new AdminSettingsRequestError(`${field} 必须是 dingtalk、feishu 或 wecom。`);
}

function optionalStringOverride(value: string): RuntimeSettingOverride<string> {
  return value ? replace(value) : { mode: "clear" };
}

function replace<T>(value: T): RuntimeSettingOverride<T> {
  return { mode: "replace", value };
}

function platformLabel(platform: ChatPlatform): string {
  if (platform === "dingtalk") return "钉钉";
  if (platform === "wecom") return "企业微信";
  return "飞书";
}

function safeErrorCode(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return error instanceof Error && error.name ? error.name : "UNKNOWN";
}
