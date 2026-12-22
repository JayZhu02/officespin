import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Clock,
  Cloud,
  Headphones,
  Info,
  LoaderCircle,
  MessageCircleMore,
  RefreshCw,
  RotateCcw,
  Save,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  TestTube2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { adminApi, ApiError } from "../api";
import type { ToastMessage } from "../useJukebox";
import type {
  AdminEditableSettings,
  AdminSecretDescriptor,
  AdminSecretField,
  AdminSecretOperations,
  ChatPlatformId,
  OfficeAutomationSettings,
  SecretOperation,
} from "../types";
import { useAdminSettings } from "../useAdminSettings";
import { SecretField } from "./SecretField";
import { Toast } from "./Toast";

const secretFields: AdminSecretField[] = [
  "feishu.appSecret",
  "dingtalk.clientSecret",
  "wecom.secret",
  "spotify.clientSecret",
];

const DEFAULT_WECOM_SETTINGS = {
  botId: "",
  allowDirectMessages: true,
  adminUserIds: [] as string[],
};

const keepSecrets = (): AdminSecretOperations => Object.fromEntries(
  secretFields.map((field) => [field, { mode: "keep" }]),
) as AdminSecretOperations;

const unsetSecret: AdminSecretDescriptor = {
  configured: false,
  source: "unset",
};

const DEFAULT_AUTOMATION_SETTINGS: OfficeAutomationSettings = {
  autoDjEnabled: false,
  autoDjMood: "轻音乐",
  quietHoursEnabled: false,
  quietStart: "12:00",
  quietEnd: "13:30",
  quietVolume: 20,
  autoPauseEnabled: false,
  autoPauseTime: "19:00",
  dailySummaryEnabled: false,
  blockedTerms: [],
};

const settingsCategories = [
  {
    id: "integrations",
    label: "集成与平台",
    description: "连接聊天平台，并管理音乐服务的应用凭据与授权。",
    icon: Cloud,
  },
  {
    id: "request-policy",
    label: "点歌规则",
    description: "控制内容过滤、重复点歌与搜索会话的有效时间。",
    icon: ShieldCheck,
  },
  {
    id: "playback",
    label: "播放设置",
    description: "设置默认 Spotify Connect 设备和可选网络代理。",
    icon: Headphones,
  },
  {
    id: "automation",
    label: "办公自动化",
    description: "配置歌荒自动续播（Auto-DJ）、午休降音量与下班定时暂停。",
    icon: Clock,
  },
  {
    id: "system",
    label: "系统信息",
    description: "查看当前服务的只读启动参数与运行状态。",
    icon: Info,
  },
] as const;

type SettingsSectionId = typeof settingsCategories[number]["id"];

function parseIds(value: string): string[] {
  return [...new Set(
    value
      .split(/[\n,，]+/)
      .map((item) => item.trim())
      .filter(Boolean),
  )];
}

function asIdText(values: string[]): string {
  return values.join("\n");
}

function isHttpUrl(value: string): boolean {
  if (!value.trim()) return true;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:")
      && !url.username
      && !url.password
    );
  } catch {
    return false;
  }
}

type ValidationErrors = Partial<Record<string, string>>;

interface ValidationErrorLocation {
  section: SettingsSectionId;
  focusId: string;
  label: string;
  expandSpotify?: boolean;
  platform?: ChatPlatformId;
}

const validationErrorLocations: Record<string, ValidationErrorLocation> = {
  "feishu.appId": {
    section: "integrations",
    focusId: "feishu-app-id",
    label: "飞书配置",
    platform: "feishu",
  },
  "feishu.appSecret": {
    section: "integrations",
    focusId: "feishu-app-secret-mode",
    label: "飞书配置",
    platform: "feishu",
  },
  "dingtalk.clientId": {
    section: "integrations",
    focusId: "dingtalk-client-id",
    label: "钉钉配置",
    platform: "dingtalk",
  },
  "dingtalk.clientSecret": {
    section: "integrations",
    focusId: "dingtalk-client-secret-mode",
    label: "钉钉配置",
    platform: "dingtalk",
  },
  "dingtalk.queueLimit": {
    section: "integrations",
    focusId: "dingtalk-queue-limit",
    label: "钉钉配置",
    platform: "dingtalk",
  },
  "dingtalk.busyCooldownSeconds": {
    section: "integrations",
    focusId: "dingtalk-busy-cooldown",
    label: "钉钉配置",
    platform: "dingtalk",
  },
  "wecom.botId": {
    section: "integrations",
    focusId: "wecom-bot-id",
    label: "企业微信配置",
    platform: "wecom",
  },
  "wecom.secret": {
    section: "integrations",
    focusId: "wecom-bot-secret-mode",
    label: "企业微信配置",
    platform: "wecom",
  },
  "spotify.clientId": {
    section: "integrations",
    focusId: "spotify-client-id",
    label: "Spotify 授权",
    expandSpotify: true,
  },
  "spotify.clientSecret": {
    section: "integrations",
    focusId: "spotify-client-secret-mode",
    label: "Spotify 授权",
    expandSpotify: true,
  },
  "spotify.proxyUrl": {
    section: "playback",
    focusId: "spotify-proxy-url",
    label: "播放设置",
  },
  "requestPolicy.deduplicateWindowMinutes": {
    section: "request-policy",
    focusId: "deduplicate-window",
    label: "点歌规则",
  },
  "requestPolicy.searchSessionMinutes": {
    section: "request-policy",
    focusId: "search-session-minutes",
    label: "点歌规则",
  },
};

function validateSettings(
  settings: AdminEditableSettings,
  secrets: AdminSecretOperations,
  descriptors: Partial<Record<AdminSecretField, AdminSecretDescriptor>>,
  platform?: ChatPlatformId,
): ValidationErrors {
  const errors: ValidationErrors = {};
  const checkedPlatform = platform ?? settings.activeChatPlatform;
  const secretAvailable = (field: AdminSecretField) => {
    const operation = secrets[field] ?? { mode: "keep" };
    if (operation.mode === "replace") return operation.value.trim().length > 0;
    if (operation.mode === "clear") return false;
    if (operation.mode === "inherit") {
      return descriptors[field]?.environmentConfigured === true;
    }
    return descriptors[field]?.configured === true;
  };

  if (checkedPlatform === "feishu") {
    if (!settings.feishu.appId.trim()) errors["feishu.appId"] = "请输入飞书 App ID";
    if (!secretAvailable("feishu.appSecret")) {
      errors["feishu.appSecret"] = "启用飞书前需要配置 App Secret";
    }
  }

  if (checkedPlatform === "dingtalk") {
    if (!settings.dingtalk.clientId.trim()) errors["dingtalk.clientId"] = "请输入钉钉 Client ID";
    if (!secretAvailable("dingtalk.clientSecret")) {
      errors["dingtalk.clientSecret"] = "启用钉钉前需要配置 Client Secret";
    }
  }

  if (checkedPlatform === "wecom") {
    const wecom = settings.wecom ?? DEFAULT_WECOM_SETTINGS;
    if (!wecom.botId.trim()) errors["wecom.botId"] = "请输入企业微信 Bot ID";
    if (!secretAvailable("wecom.secret")) {
      errors["wecom.secret"] = "启用企业微信前需要配置机器人 Secret";
    }
  }

  if (platform === undefined) {
    const spotifyHasClientId = settings.spotify.clientId.trim().length > 0;
    const spotifyHasClientSecret = secretAvailable("spotify.clientSecret");
    if (!spotifyHasClientId && spotifyHasClientSecret) {
      errors["spotify.clientId"] = "已配置 Client Secret 时也需要 Spotify Client ID";
    }
    if (spotifyHasClientId && !spotifyHasClientSecret) {
      errors["spotify.clientSecret"] = "已配置 Client ID 时也需要 Spotify Client Secret";
    }
    if (!isHttpUrl(settings.spotify.proxyUrl)) {
      errors["spotify.proxyUrl"] = "代理地址须以 http:// 或 https:// 开头，且不能包含账号密码";
    }
  }
  if (platform === undefined || platform === "dingtalk") {
    if (!Number.isInteger(settings.dingtalk.queueLimit)
      || settings.dingtalk.queueLimit < 1
      || settings.dingtalk.queueLimit > 10_000) {
      errors["dingtalk.queueLimit"] = "队列上限应为 1–10000 的整数";
    }
    if (!Number.isInteger(settings.dingtalk.busyCooldownSeconds)
      || settings.dingtalk.busyCooldownSeconds < 1
      || settings.dingtalk.busyCooldownSeconds > 3_600) {
      errors["dingtalk.busyCooldownSeconds"] = "繁忙冷却应为 1–3600 秒";
    }
  }
  if (platform === undefined) {
    if (!Number.isInteger(settings.requestPolicy.deduplicateWindowMinutes)
      || settings.requestPolicy.deduplicateWindowMinutes < 0
      || settings.requestPolicy.deduplicateWindowMinutes > 10_080) {
      errors["requestPolicy.deduplicateWindowMinutes"] = "去重时间应为 0–10080 分钟";
    }
    if (!Number.isInteger(settings.requestPolicy.searchSessionMinutes)
      || settings.requestPolicy.searchSessionMinutes < 1
      || settings.requestPolicy.searchSessionMinutes > 60) {
      errors["requestPolicy.searchSessionMinutes"] = "搜索结果有效期应为 1–60 分钟";
    }
    const skipCooldown = settings.requestPolicy.skipCooldownSeconds ?? 0;
    if (!Number.isInteger(skipCooldown) || skipCooldown < 0 || skipCooldown > 300) {
      errors["requestPolicy.skipCooldownSeconds"] = "切歌冷却应为 0–300 秒";
    }
    const skipVotes = settings.requestPolicy.skipVoteThreshold ?? 1;
    if (!Number.isInteger(skipVotes) || skipVotes < 1 || skipVotes > 10) {
      errors["requestPolicy.skipVoteThreshold"] = "投票切歌人数应为 1–10 人";
    }
  }
  return errors;
}

function FieldError({ message }: { message?: string }) {
  return message ? <small className="field-error">{message}</small> : null;
}

function PlatformState({
  connected,
  reconnecting,
  active,
  message,
}: {
  connected: boolean;
  reconnecting?: boolean;
  active: boolean;
  message?: string | null;
}) {
  const label = message ?? (reconnecting ? "重连中" : connected ? "已连接" : "未连接");
  return (
    <span className={`platform-state ${connected ? "is-connected" : ""}`}>
      <CircleDot size={13} aria-hidden="true" />
      {label}{active && !message ? " · 当前启用" : ""}
    </span>
  );
}

function formatUptime(seconds?: number): string {
  if (seconds === undefined) return "—";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  return [days ? `${days} 天` : null, hours ? `${hours} 小时` : null, `${minutes} 分钟`]
    .filter(Boolean)
    .join(" ");
}

export function SettingsPage() {
  const admin = useAdminSettings();
  const [draft, setDraft] = useState<AdminEditableSettings | null>(null);
  const [baseline, setBaseline] = useState<AdminEditableSettings | null>(null);
  const [secretOperations, setSecretOperations] = useState<AdminSecretOperations>(keepSecrets);
  const [feishuAdminText, setFeishuAdminText] = useState("");
  const [dingTalkAdminText, setDingTalkAdminText] = useState("");
  const [wecomAdminText, setWecomAdminText] = useState("");
  const [showValidation, setShowValidation] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingPlatform, setTestingPlatform] = useState<ChatPlatformId | null>(null);
  const [activeSection, setActiveSection] = useState<SettingsSectionId>("integrations");
  const [spotifyExpanded, setSpotifyExpanded] = useState(false);
  const [automation, setAutomation] = useState<OfficeAutomationSettings>(DEFAULT_AUTOMATION_SETTINGS);
  const [blockedTermsText, setBlockedTermsText] = useState("");
  const [automationLoaded, setAutomationLoaded] = useState(false);
  const [automationSaving, setAutomationSaving] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  useEffect(() => {
    if (activeSection !== "automation" || automationLoaded) return;
    const controller = new AbortController();
    void adminApi.getAutomation(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setAutomation(data);
          setBlockedTermsText(asIdText(data.blockedTerms ?? []));
          setAutomationLoaded(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setAutomationLoaded(true);
      });
    return () => controller.abort();
  }, [activeSection, automationLoaded]);

  const saveAutomation = async () => {
    if (automationSaving) return;
    setAutomationSaving(true);
    try {
      const payload: OfficeAutomationSettings = {
        ...automation,
        blockedTerms: parseIds(blockedTermsText),
      };
      const saved = await adminApi.updateAutomation(payload);
      setAutomation(saved);
      setBlockedTermsText(asIdText(saved.blockedTerms ?? []));
      setToast({ id: Date.now(), tone: "success", message: "办公自动化与禁播规则已保存并即时生效。" });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "保存办公自动化设置失败";
      setToast({ id: Date.now(), tone: "error", message });
    } finally {
      setAutomationSaving(false);
    }
  };

  useEffect(() => {
    if (!admin.data) return;
    setDraft(admin.data.settings);
    setBaseline(admin.data.settings);
    setSecretOperations(keepSecrets());
    setFeishuAdminText(asIdText(admin.data.settings.feishu.adminOpenIds));
    setDingTalkAdminText(asIdText(admin.data.settings.dingtalk.adminIds));
    setWecomAdminText(asIdText(admin.data.settings.wecom?.adminUserIds ?? []));
    setShowValidation(false);
    setSpotifyExpanded(false);
  }, [admin.data]);

  const validationErrors = useMemo(
    () => draft && admin.data
      ? validateSettings(draft, secretOperations, admin.data.secrets)
      : {},
    [admin.data, draft, secretOperations],
  );
  const dirty = Boolean(
    draft
      && baseline
      && (
        JSON.stringify(draft) !== JSON.stringify(baseline)
        || Object.values(secretOperations).some((operation) => operation?.mode !== "keep")
      ),
  );
  const selectedPlatformStatus = draft
    ? admin.data?.platforms.find((item) => item.platform === draft.activeChatPlatform)
    : undefined;
  const needsPlatformActivation = Boolean(
    draft
    && (
      !selectedPlatformStatus?.active
      || (!selectedPlatformStatus.connected && !selectedPlatformStatus.reconnecting)
    ),
  );

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const setSecret = (field: AdminSecretField, operation: SecretOperation) => {
    setSecretOperations((current) => ({ ...current, [field]: operation }));
  };

  const updateDraft = (updater: (settings: AdminEditableSettings) => AdminEditableSettings) => {
    setDraft((current) => current ? updater(current) : current);
  };

  const revealFirstValidationError = (errors: ValidationErrors) => {
    if (!draft) return null;
    const firstField = Object.keys(errors)[0];
    const location = firstField ? validationErrorLocations[firstField] : undefined;
    if (!location) return null;
    setActiveSection(location.section);
    if (location.expandSpotify) setSpotifyExpanded(true);
    const focusId = location.platform && location.platform !== draft.activeChatPlatform
      ? `chat-platform-${location.platform}`
      : location.focusId;
    window.setTimeout(() => document.getElementById(focusId)?.focus(), 0);
    return location;
  };

  const testPlatform = async (platform: ChatPlatformId) => {
    if (!draft || !admin.data) return;
    const errors = validateSettings(draft, secretOperations, admin.data.secrets, platform);
    if (Object.keys(errors).length > 0) {
      setShowValidation(true);
      const location = revealFirstValidationError(errors);
      setToast({
        id: Date.now(),
        tone: "error",
        message: `请先修正${location ? `“${location.label}”` : "配置"}中的问题，再测试连接。`,
      });
      return;
    }
    const persisted = admin.data.settings;
    const testSettings: AdminEditableSettings = platform === "feishu"
      ? {
          ...persisted,
          activeChatPlatform: platform,
          feishu: draft.feishu,
        }
      : platform === "wecom"
        ? {
            ...persisted,
            activeChatPlatform: platform,
            wecom: draft.wecom ?? DEFAULT_WECOM_SETTINGS,
          }
        : {
            ...persisted,
            activeChatPlatform: platform,
            dingtalk: draft.dingtalk,
          };
    const platformSecretField: AdminSecretField = platform === "feishu"
      ? "feishu.appSecret"
      : platform === "wecom"
        ? "wecom.secret"
        : "dingtalk.clientSecret";
    setTestingPlatform(platform);
    try {
      const result = await adminApi.testChatPlatform(platform, {
        settings: testSettings,
        secrets: {
          [platformSecretField]: secretOperations[platformSecretField] ?? { mode: "keep" },
        },
      });
      if (!result.ok) throw new Error(result.message || "连接测试失败");
      setToast({ id: Date.now(), tone: "success", message: result.message || "连接测试成功。" });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "连接测试失败";
      setToast({
        id: Date.now(),
        tone: "error",
        message: `${message}；当前已连接的平台仍保持运行。`,
      });
    } finally {
      setTestingPlatform(null);
    }
  };

  const saveAndActivate = async () => {
    if (!draft || !admin.data || saving) return;
    setShowValidation(true);
    if (Object.keys(validationErrors).length > 0) {
      const location = revealFirstValidationError(validationErrors);
      setToast({
        id: Date.now(),
        tone: "error",
        message: `“${location?.label ?? "设置"}”有配置未通过校验，已定位到首个问题。`,
      });
      return;
    }
    setSaving(true);
    try {
      let saved = admin.data;
      const settingsWereChanged = dirty;
      if (settingsWereChanged) {
        saved = await adminApi.updateSettings({
          revision: admin.data.revision,
          settings: draft,
          secrets: secretOperations,
        });
        admin.replaceData(saved);
      }
      try {
        const activated = await adminApi.activateChatPlatform(
          draft.activeChatPlatform,
          saved.revision,
        );
        admin.replaceData(activated);
        const restartMessage = activated.runtimeApplication?.status === "restart_required"
          ? activated.runtimeApplication.message
          : null;
        setToast({
          id: Date.now(),
          tone: restartMessage ? "error" : "success",
          message: restartMessage
            ?? `${draft.activeChatPlatform === "feishu" ? "飞书" : draft.activeChatPlatform === "wecom" ? "企业微信" : "钉钉"}配置已保存并启用。`,
        });
      } catch (reason) {
        if (reason instanceof ApiError && reason.code === "SETTINGS_REVISION_CONFLICT") {
          await admin.reload();
          setToast({
            id: Date.now(),
            tone: "error",
            message: "设置已被其他页面更新，当前页面已刷新；请核对后重新启用。",
          });
          return;
        }
        const message = reason instanceof ApiError ? reason.message : "新平台启用失败";
        setToast({
          id: Date.now(),
          tone: "error",
          message: `${message}；${settingsWereChanged ? "配置已保存，" : ""}旧平台仍保持连接，可直接重试。`,
        });
      }
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === "SETTINGS_REVISION_CONFLICT") {
        await admin.reload();
        setToast({
          id: Date.now(),
          tone: "error",
          message: "设置已被其他页面更新，当前页面已刷新；请核对后重新提交。",
        });
        return;
      }
      const message = reason instanceof Error ? reason.message : "保存设置失败";
      setToast({ id: Date.now(), tone: "error", message });
    } finally {
      setSaving(false);
    }
  };

  const resetDraft = () => {
    if (!baseline) return;
    setDraft(baseline);
    setSecretOperations(keepSecrets());
    setFeishuAdminText(asIdText(baseline.feishu.adminOpenIds));
    setDingTalkAdminText(asIdText(baseline.dingtalk.adminIds));
    setWecomAdminText(asIdText(baseline.wecom?.adminUserIds ?? []));
    setShowValidation(false);
  };

  if (admin.loading && !admin.data) {
    return (
      <main className="settings-loading" aria-live="polite">
        <LoaderCircle className="spin" size={24} aria-hidden="true" />
        <p>正在读取管理设置…</p>
      </main>
    );
  }

  if (admin.error && !admin.data) {
    return (
      <main className="settings-load-error">
        <AlertTriangle size={28} aria-hidden="true" />
        <h1>设置暂时无法读取</h1>
        <p>{admin.error}</p>
        <button type="button" onClick={() => void admin.reload()}>
          <RefreshCw size={16} aria-hidden="true" />重新加载
        </button>
      </main>
    );
  }

  if (!draft || !admin.data) return null;

  const descriptor = (field: AdminSecretField) => admin.data?.secrets[field] ?? unsetSecret;
  const operation = (field: AdminSecretField) => secretOperations[field] ?? { mode: "keep" };
  const error = (field: string) => showValidation ? validationErrors[field] : undefined;
  const platformState = (platform: ChatPlatformId) => admin.data?.platforms.find(
    (item) => item.platform === platform,
  );

  const activeCategory = settingsCategories.find((category) => category.id === activeSection)
    ?? settingsCategories[0];

  return (
    <>
      <main className="settings-workspace">
        <aside className="settings-sidebar" aria-label="设置分类">
          <div className="settings-sidebar-heading">
            <Settings2 size={18} aria-hidden="true" />
            <span>管理设置</span>
          </div>
          <nav>
            {settingsCategories.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-current={activeSection === id ? "page" : undefined}
                aria-controls={`${id}-panel`}
                onClick={() => setActiveSection(id)}
              >
                <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                <span>{label}</span>
                <ChevronRight size={14} className="settings-nav-chevron" aria-hidden="true" />
              </button>
            ))}
          </nav>
          <div className="settings-revision">
            <span>配置版本</span>
            <strong>r{admin.data.revision}</strong>
          </div>
        </aside>

        <form
          className="settings-content"
          aria-label="管理设置"
          onSubmit={(event) => {
            event.preventDefault();
            void saveAndActivate();
          }}
        >
          <div className="settings-page-heading">
            <div className="settings-page-heading-copy">
              <h1>{activeCategory.label}</h1>
              <p>{activeCategory.description}</p>
              {activeSection === "integrations" && (
                <span className="settings-security-note">
                  <ShieldCheck size={13} aria-hidden="true" />
                  密钥由当前 Windows 账户加密，页面不会回显完整内容。
                </span>
              )}
            </div>
            <div className={`unsaved-state ${dirty ? "is-dirty" : ""}`} role="status">
              <CircleDot size={13} aria-hidden="true" />
              {dirty ? "有未保存的更改" : "所有更改已保存"}
            </div>
          </div>

          {activeSection === "integrations" && (
          <section
            id="integrations-panel"
            className="settings-section"
            aria-label="集成与平台"
          >

            <fieldset className="platform-choice">
              <legend>当前聊天平台</legend>
              {(["dingtalk", "feishu", "wecom"] as const).map((platform) => {
                const status = platformState(platform);
                const label = platform === "dingtalk"
                  ? "钉钉"
                  : platform === "wecom"
                    ? "企业微信"
                    : "飞书";
                return (
                  <label
                    key={platform}
                    className={draft.activeChatPlatform === platform ? "is-selected" : ""}
                  >
                    <input
                      id={`chat-platform-${platform}`}
                      type="radio"
                      name="active-chat-platform"
                      value={platform}
                      checked={draft.activeChatPlatform === platform}
                      onChange={() => updateDraft((settings) => ({
                        ...settings,
                        activeChatPlatform: platform,
                      }))}
                    />
                    <MessageCircleMore size={19} aria-hidden="true" />
                    <span>
                      <strong>{label}</strong>
                      <small>{draft.activeChatPlatform === platform ? "保存后启用" : "配置保留"}</small>
                    </span>
                    <PlatformState
                      connected={status?.connected ?? false}
                      reconnecting={status?.reconnecting}
                      active={status?.active ?? false}
                      message={status?.message}
                    />
                  </label>
                );
              })}
            </fieldset>

            {draft.activeChatPlatform === "feishu" && (
            <div className="integration-group" aria-labelledby="feishu-heading">
              <div className="integration-heading">
                <div>
                  <span className="integration-monogram">飞</span>
                  <div>
                    <h3 id="feishu-heading">飞书机器人</h3>
                    <p>通过长连接接收群聊与私聊点歌指令。</p>
                  </div>
                </div>
                <button
                  className="secondary-action"
                  type="button"
                  disabled={testingPlatform !== null}
                  onClick={() => void testPlatform("feishu")}
                >
                  {testingPlatform === "feishu"
                    ? <LoaderCircle className="spin" size={15} aria-hidden="true" />
                    : <TestTube2 size={15} aria-hidden="true" />}
                  测试连接
                </button>
              </div>
              <div className="settings-row">
                <div><label htmlFor="feishu-app-id">App ID</label><p>飞书开放平台应用凭证。</p></div>
                <div>
                  <input
                    id="feishu-app-id"
                    value={draft.feishu.appId}
                    aria-invalid={Boolean(error("feishu.appId"))}
                    placeholder="cli_xxxxxxxxxxxxxxxx"
                    onChange={(event) => updateDraft((settings) => ({
                      ...settings,
                      feishu: { ...settings.feishu, appId: event.target.value },
                    }))}
                  />
                  <FieldError message={error("feishu.appId")} />
                </div>
              </div>
              <div className="settings-row secret-row">
                <div><span>App Secret</span><p>密钥仅写入服务端，不会回显。</p></div>
                <SecretField
                  id="feishu-app-secret"
                  label="飞书 App Secret"
                  descriptor={descriptor("feishu.appSecret")}
                  operation={operation("feishu.appSecret")}
                  error={error("feishu.appSecret")}
                  onChange={(value) => setSecret("feishu.appSecret", value)}
                />
              </div>
              <div className="settings-row">
                <div><label htmlFor="feishu-admin-ids">管理员 Open ID</label><p>每行或逗号分隔，可执行管理命令。</p></div>
                <div>
                  <textarea
                    id="feishu-admin-ids"
                    rows={3}
                    value={feishuAdminText}
                    aria-invalid={Boolean(error("feishu.adminOpenIds"))}
                    placeholder="ou_xxxxxxxxxxxxxxxx"
                    onChange={(event) => {
                      const value = event.target.value;
                      setFeishuAdminText(value);
                      updateDraft((settings) => ({
                        ...settings,
                        feishu: { ...settings.feishu, adminOpenIds: parseIds(value) },
                      }));
                    }}
                  />
                  <FieldError message={error("feishu.adminOpenIds")} />
                </div>
              </div>
              <div className="settings-row paired-toggles">
                <div><span>消息范围</span><p>控制机器人在哪些会话中响应。</p></div>
                <div>
                  <label className="switch-control">
                    <input
                      type="checkbox"
                      checked={draft.feishu.requireMention}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        feishu: { ...settings.feishu, requireMention: event.target.checked },
                      }))}
                    />
                    <span aria-hidden="true" />
                    群聊需要 @机器人
                  </label>
                  <label className="switch-control">
                    <input
                      type="checkbox"
                      checked={draft.feishu.allowDirectMessages}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        feishu: { ...settings.feishu, allowDirectMessages: event.target.checked },
                      }))}
                    />
                    <span aria-hidden="true" />
                    允许私聊点歌
                  </label>
                </div>
              </div>
              <div className="settings-row paired-toggles">
                <div><span>交互与提醒</span><p>控制群话题防刷屏、开播轻提醒与消息表情回应。</p></div>
                <div>
                  <label className="switch-control">
                    <input
                      type="checkbox"
                      checked={draft.feishu.replyInThread ?? false}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        feishu: { ...settings.feishu, replyInThread: event.target.checked },
                      }))}
                    />
                    <span aria-hidden="true" />
                    话题内回复（防群刷屏）
                  </label>
                  <label className="switch-control">
                    <input
                      type="checkbox"
                      checked={draft.feishu.reactOnReceive ?? true}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        feishu: { ...settings.feishu, reactOnReceive: event.target.checked },
                      }))}
                    />
                    <span aria-hidden="true" />
                    收到点歌贴 👀 表情
                  </label>
                  <label className="switch-control">
                    <input
                      type="checkbox"
                      checked={draft.feishu.announceNowPlaying ?? false}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        feishu: { ...settings.feishu, announceNowPlaying: event.target.checked },
                      }))}
                    />
                    <span aria-hidden="true" />
                    轮到点歌时发送开播提醒卡
                  </label>
                  <label className="switch-control">
                    <input
                      type="checkbox"
                      checked={draft.feishu.announceMentionRequester ?? false}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        feishu: { ...settings.feishu, announceMentionRequester: event.target.checked },
                      }))}
                    />
                    <span aria-hidden="true" />
                    开播提醒时 @点歌人
                  </label>
                </div>
              </div>
            </div>
            )}

            {draft.activeChatPlatform === "wecom" && (
            <div className="integration-group" aria-labelledby="wecom-heading">
              <div className="integration-heading">
                <div>
                  <span className="integration-monogram">企</span>
                  <div>
                    <h3 id="wecom-heading">企业微信智能机器人</h3>
                    <p>通过官方 WebSocket 长连接接收群聊与单聊点歌指令，无需公网回调地址。</p>
                  </div>
                </div>
                <button
                  className="secondary-action"
                  type="button"
                  disabled={testingPlatform !== null}
                  onClick={() => void testPlatform("wecom")}
                >
                  {testingPlatform === "wecom"
                    ? <LoaderCircle className="spin" size={15} aria-hidden="true" />
                    : <TestTube2 size={15} aria-hidden="true" />}
                  测试连接
                </button>
              </div>
              <div className="settings-row">
                <div><label htmlFor="wecom-bot-id">Bot ID</label><p>企业微信管理后台智能机器人（API 长连接模式）Bot ID。</p></div>
                <div>
                  <input
                    id="wecom-bot-id"
                    value={(draft.wecom ?? DEFAULT_WECOM_SETTINGS).botId}
                    aria-invalid={Boolean(error("wecom.botId"))}
                    placeholder="aib_xxxxxxxxxxxxxxxx"
                    onChange={(event) => updateDraft((settings) => ({
                      ...settings,
                      wecom: { ...(settings.wecom ?? DEFAULT_WECOM_SETTINGS), botId: event.target.value },
                    }))}
                  />
                  <FieldError message={error("wecom.botId")} />
                </div>
              </div>
              <div className="settings-row secret-row">
                <div><span>机器人 Secret</span><p>密钥仅写入服务端，不会回显。</p></div>
                <SecretField
                  id="wecom-bot-secret"
                  label="企业微信 Secret"
                  descriptor={descriptor("wecom.secret")}
                  operation={operation("wecom.secret")}
                  error={error("wecom.secret")}
                  onChange={(value) => setSecret("wecom.secret", value)}
                />
              </div>
              <div className="settings-row">
                <div><label htmlFor="wecom-admin-ids">管理员 UserID</label><p>每行或逗号分隔，可执行管理命令。</p></div>
                <div>
                  <textarea
                    id="wecom-admin-ids"
                    rows={3}
                    value={wecomAdminText}
                    aria-invalid={Boolean(error("wecom.adminUserIds"))}
                    placeholder="zhangsan"
                    onChange={(event) => {
                      const value = event.target.value;
                      setWecomAdminText(value);
                      updateDraft((settings) => ({
                        ...settings,
                        wecom: { ...(settings.wecom ?? DEFAULT_WECOM_SETTINGS), adminUserIds: parseIds(value) },
                      }));
                    }}
                  />
                  <FieldError message={error("wecom.adminUserIds")} />
                </div>
              </div>
              <div className="settings-row paired-toggles">
                <div><span>消息范围</span><p>控制机器人在单聊会话中是否响应。</p></div>
                <div>
                  <label className="switch-control">
                    <input
                      type="checkbox"
                      checked={(draft.wecom ?? DEFAULT_WECOM_SETTINGS).allowDirectMessages}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        wecom: {
                          ...(settings.wecom ?? DEFAULT_WECOM_SETTINGS),
                          allowDirectMessages: event.target.checked,
                        },
                      }))}
                    />
                    <span aria-hidden="true" />
                    允许单聊点歌
                  </label>
                </div>
              </div>
            </div>
            )}

            {draft.activeChatPlatform === "dingtalk" && (
            <div className="integration-group" aria-labelledby="dingtalk-heading">
              <div className="integration-heading">
                <div>
                  <span className="integration-monogram is-blue">钉</span>
                  <div>
                    <h3 id="dingtalk-heading">钉钉机器人</h3>
                    <p>保留现有 Stream 连接配置与消息队列保护。</p>
                  </div>
                </div>
                <button
                  className="secondary-action"
                  type="button"
                  disabled={testingPlatform !== null}
                  onClick={() => void testPlatform("dingtalk")}
                >
                  {testingPlatform === "dingtalk"
                    ? <LoaderCircle className="spin" size={15} aria-hidden="true" />
                    : <TestTube2 size={15} aria-hidden="true" />}
                  测试连接
                </button>
              </div>
              <div className="settings-row">
                <div><label htmlFor="dingtalk-client-id">Client ID</label><p>钉钉企业内部应用凭证。</p></div>
                <div>
                  <input
                    id="dingtalk-client-id"
                    value={draft.dingtalk.clientId}
                    aria-invalid={Boolean(error("dingtalk.clientId"))}
                    onChange={(event) => updateDraft((settings) => ({
                      ...settings,
                      dingtalk: { ...settings.dingtalk, clientId: event.target.value },
                    }))}
                  />
                  <FieldError message={error("dingtalk.clientId")} />
                </div>
              </div>
              <div className="settings-row secret-row">
                <div><span>Client Secret</span><p>密钥仅写入服务端，不会回显。</p></div>
                <SecretField
                  id="dingtalk-client-secret"
                  label="钉钉 Client Secret"
                  descriptor={descriptor("dingtalk.clientSecret")}
                  operation={operation("dingtalk.clientSecret")}
                  error={error("dingtalk.clientSecret")}
                  onChange={(value) => setSecret("dingtalk.clientSecret", value)}
                />
              </div>
              <div className="settings-row">
                <div><label htmlFor="dingtalk-admin-ids">管理员用户 ID</label><p>每行或逗号分隔，可执行管理命令。</p></div>
                <div>
                  <textarea
                    id="dingtalk-admin-ids"
                    rows={3}
                    value={dingTalkAdminText}
                    aria-invalid={Boolean(error("dingtalk.adminIds"))}
                    onChange={(event) => {
                      const value = event.target.value;
                      setDingTalkAdminText(value);
                      updateDraft((settings) => ({
                        ...settings,
                        dingtalk: { ...settings.dingtalk, adminIds: parseIds(value) },
                      }));
                    }}
                  />
                  <FieldError message={error("dingtalk.adminIds")} />
                </div>
              </div>
              <div className="settings-row split-inputs">
                <div><span>消息保护</span><p>限制积压消息并避免繁忙响应刷屏。</p></div>
                <div>
                  <label htmlFor="dingtalk-queue-limit">
                    队列上限
                    <input
                      id="dingtalk-queue-limit"
                      type="number"
                      min={1}
                      max={10_000}
                      value={draft.dingtalk.queueLimit}
                      aria-invalid={Boolean(error("dingtalk.queueLimit"))}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        dingtalk: { ...settings.dingtalk, queueLimit: Number(event.target.value) },
                      }))}
                    />
                    <FieldError message={error("dingtalk.queueLimit")} />
                  </label>
                  <label htmlFor="dingtalk-busy-cooldown">
                    繁忙冷却（秒）
                    <input
                      id="dingtalk-busy-cooldown"
                      type="number"
                      min={1}
                      max={3_600}
                      value={draft.dingtalk.busyCooldownSeconds}
                      aria-invalid={Boolean(error("dingtalk.busyCooldownSeconds"))}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        dingtalk: {
                          ...settings.dingtalk,
                          busyCooldownSeconds: Number(event.target.value),
                        },
                      }))}
                    />
                    <FieldError message={error("dingtalk.busyCooldownSeconds")} />
                  </label>
                </div>
              </div>
            </div>
            )}

            <details
              className="integration-group spotify-integration"
              open={spotifyExpanded}
              onToggle={(event) => setSpotifyExpanded(event.currentTarget.open)}
            >
              <summary className="integration-heading">
                <div>
                  <span className="integration-monogram is-spotify">S</span>
                  <div>
                    <h3>Spotify 授权</h3>
                    <p>配置音乐搜索匹配与 Spotify Connect 播放凭据。</p>
                  </div>
                </div>
                <span className="spotify-summary-state">
                  <span className={`spotify-auth-state ${admin.data.spotifyAuthorized ? "is-authorized" : ""}`}>
                    {admin.data.spotifyAuthorized
                      ? <CheckCircle2 size={14} aria-hidden="true" />
                      : <AlertTriangle size={14} aria-hidden="true" />}
                    {admin.data.spotifyAuthorized ? "已授权" : "等待授权"}
                  </span>
                  <ChevronRight className="spotify-summary-chevron" size={15} aria-hidden="true" />
                </span>
              </summary>
              <div className="spotify-integration-body">
                <div className="settings-row">
                  <div><label htmlFor="spotify-client-id">Client ID</label><p>Spotify 开发者应用凭证。</p></div>
                  <div>
                    <input
                      id="spotify-client-id"
                      value={draft.spotify.clientId}
                      aria-invalid={Boolean(error("spotify.clientId"))}
                      onChange={(event) => updateDraft((settings) => ({
                        ...settings,
                        spotify: { ...settings.spotify, clientId: event.target.value },
                      }))}
                    />
                    <FieldError message={error("spotify.clientId")} />
                  </div>
                </div>
                <div className="settings-row secret-row">
                  <div><span>Client Secret</span><p>密钥仅写入服务端，不会回显。</p></div>
                  <SecretField
                    id="spotify-client-secret"
                    label="Spotify Client Secret"
                    descriptor={descriptor("spotify.clientSecret")}
                    operation={operation("spotify.clientSecret")}
                    error={error("spotify.clientSecret")}
                    onChange={(value) => setSecret("spotify.clientSecret", value)}
                  />
                </div>
                <div className="settings-row">
                  <div><span>账户授权</span><p>凭证变更后，需要重新完成 Spotify OAuth。</p></div>
                  <div className="inline-action">
                    <span>{admin.data.spotifyAuthorized ? "当前账户可用" : "尚未连接 Spotify 账户"}</span>
                    <a href="/auth/spotify">
                      <RefreshCw size={15} aria-hidden="true" />
                      {admin.data.spotifyAuthorized ? "重新授权" : "立即授权"}
                    </a>
                  </div>
                </div>
              </div>
            </details>
          </section>
          )}

          {activeSection === "request-policy" && (
          <section
            id="request-policy-panel"
            className="settings-section"
            aria-label="点歌规则"
          >
            <div className="settings-row">
              <div><span>Explicit 内容</span><p>允许带有 Explicit 标识的歌曲进入队列。</p></div>
              <label className="switch-control">
                <input
                  type="checkbox"
                  checked={draft.requestPolicy.allowExplicit}
                  onChange={(event) => updateDraft((settings) => ({
                    ...settings,
                    requestPolicy: {
                      ...settings.requestPolicy,
                      allowExplicit: event.target.checked,
                    },
                  }))}
                />
                <span aria-hidden="true" />
                {draft.requestPolicy.allowExplicit ? "允许" : "禁止"}
              </label>
            </div>
            <div className="settings-row split-inputs">
              <div><span>时间窗口</span><p>按自然歌曲标识去重，并限制搜索编号的可用时间。</p></div>
              <div>
                <label htmlFor="deduplicate-window">
                  去重时间（分钟）
                  <input
                    id="deduplicate-window"
                    type="number"
                    min={0}
                    max={10_080}
                    value={draft.requestPolicy.deduplicateWindowMinutes}
                    aria-invalid={Boolean(error("requestPolicy.deduplicateWindowMinutes"))}
                    onChange={(event) => updateDraft((settings) => ({
                      ...settings,
                      requestPolicy: {
                        ...settings.requestPolicy,
                        deduplicateWindowMinutes: Number(event.target.value),
                      },
                    }))}
                  />
                  <FieldError message={error("requestPolicy.deduplicateWindowMinutes")} />
                </label>
                <label htmlFor="search-session-minutes">
                  搜索有效期（分钟）
                  <input
                    id="search-session-minutes"
                    type="number"
                    min={1}
                    max={60}
                    value={draft.requestPolicy.searchSessionMinutes}
                    aria-invalid={Boolean(error("requestPolicy.searchSessionMinutes"))}
                    onChange={(event) => updateDraft((settings) => ({
                      ...settings,
                      requestPolicy: {
                        ...settings.requestPolicy,
                        searchSessionMinutes: Number(event.target.value),
                      },
                    }))}
                  />
                  <FieldError message={error("requestPolicy.searchSessionMinutes")} />
                </label>
              </div>
            </div>
            <div className="settings-row split-inputs">
              <div><span>切歌规则</span><p>控制非管理员切歌的冷却时间与多人投票切歌门槛。</p></div>
              <div>
                <label htmlFor="skip-cooldown-seconds">
                  切歌冷却（秒）
                  <input
                    id="skip-cooldown-seconds"
                    type="number"
                    min={0}
                    max={300}
                    value={draft.requestPolicy.skipCooldownSeconds ?? 0}
                    aria-invalid={Boolean(error("requestPolicy.skipCooldownSeconds"))}
                    onChange={(event) => updateDraft((settings) => ({
                      ...settings,
                      requestPolicy: {
                        ...settings.requestPolicy,
                        skipCooldownSeconds: Number(event.target.value),
                      },
                    }))}
                  />
                  <FieldError message={error("requestPolicy.skipCooldownSeconds")} />
                </label>
                <label htmlFor="skip-vote-threshold">
                  切歌投票人数（1=直切）
                  <input
                    id="skip-vote-threshold"
                    type="number"
                    min={1}
                    max={10}
                    value={draft.requestPolicy.skipVoteThreshold ?? 1}
                    aria-invalid={Boolean(error("requestPolicy.skipVoteThreshold"))}
                    onChange={(event) => updateDraft((settings) => ({
                      ...settings,
                      requestPolicy: {
                        ...settings.requestPolicy,
                        skipVoteThreshold: Number(event.target.value),
                      },
                    }))}
                  />
                  <FieldError message={error("requestPolicy.skipVoteThreshold")} />
                </label>
              </div>
            </div>
          </section>
          )}

          {activeSection === "playback" && (
          <section
            id="playback-panel"
            className="settings-section"
            aria-label="播放设置"
          >
            <div className="settings-row">
              <div><label htmlFor="spotify-device-name">默认设备名称</label><p>设备 ID 变化时按名称重新定位播放设备。</p></div>
              <div>
                <input
                  id="spotify-device-name"
                  value={draft.spotify.deviceName}
                  aria-invalid={Boolean(error("spotify.deviceName"))}
                  placeholder="办公室音箱"
                  onChange={(event) => updateDraft((settings) => ({
                    ...settings,
                    spotify: { ...settings.spotify, deviceName: event.target.value },
                  }))}
                />
                <FieldError message={error("spotify.deviceName")} />
              </div>
            </div>
            <div className="settings-row">
              <div><label htmlFor="spotify-proxy-url">Spotify 代理</label><p>留空表示直连；密钥和代理认证信息不会写入日志。</p></div>
              <div>
                <input
                  id="spotify-proxy-url"
                  type="url"
                  value={draft.spotify.proxyUrl}
                  aria-invalid={Boolean(error("spotify.proxyUrl"))}
                  placeholder="http://127.0.0.1:7890"
                  onChange={(event) => updateDraft((settings) => ({
                    ...settings,
                    spotify: { ...settings.spotify, proxyUrl: event.target.value },
                  }))}
                />
                <FieldError message={error("spotify.proxyUrl")} />
              </div>
            </div>
          </section>
          )}

          {activeSection === "automation" && (
          <section
            id="automation-panel"
            className="settings-section"
            aria-label="办公自动化"
          >
            <div className="settings-row">
              <div>
                <span>歌荒自动续播（Auto-DJ）</span>
                <p>当队列播完且播放器空闲时，自动从 24 小时点歌历史或指定氛围歌单续播一首。</p>
              </div>
              <label className="switch-control">
                <input
                  type="checkbox"
                  checked={automation.autoDjEnabled}
                  onChange={(event) => setAutomation((current) => ({
                    ...current,
                    autoDjEnabled: event.target.checked,
                  }))}
                />
                <span aria-hidden="true" />
                {automation.autoDjEnabled ? "已开启" : "关闭"}
              </label>
            </div>
            <div className="settings-row">
              <div>
                <label htmlFor="auto-dj-mood">兜底氛围歌单</label>
                <p>最近 24 小时无历史或均在去重窗口时，自动按此场景续播。</p>
              </div>
              <div>
                <input
                  id="auto-dj-mood"
                  value={automation.autoDjMood}
                  maxLength={40}
                  placeholder="轻音乐"
                  onChange={(event) => setAutomation((current) => ({
                    ...current,
                    autoDjMood: event.target.value,
                  }))}
                />
              </div>
            </div>
            <div className="settings-row">
              <div>
                <span>午休 / 静音时段自动降音量</span>
                <p>进入时段时记住原音量并自动调低，离开时段后自动恢复。</p>
              </div>
              <label className="switch-control">
                <input
                  type="checkbox"
                  checked={automation.quietHoursEnabled}
                  onChange={(event) => setAutomation((current) => ({
                    ...current,
                    quietHoursEnabled: event.target.checked,
                  }))}
                />
                <span aria-hidden="true" />
                {automation.quietHoursEnabled ? "已开启" : "关闭"}
              </label>
            </div>
            <div className="settings-row split-inputs">
              <div>
                <span>时段与目标音量</span>
                <p>24 小时制（HH:MM），目标音量范围 0–100。</p>
              </div>
              <div>
                <label htmlFor="quiet-start">
                  开始时间
                  <input
                    id="quiet-start"
                    type="time"
                    value={automation.quietStart}
                    onChange={(event) => setAutomation((current) => ({
                      ...current,
                      quietStart: event.target.value,
                    }))}
                  />
                </label>
                <label htmlFor="quiet-end">
                  结束时间
                  <input
                    id="quiet-end"
                    type="time"
                    value={automation.quietEnd}
                    onChange={(event) => setAutomation((current) => ({
                      ...current,
                      quietEnd: event.target.value,
                    }))}
                  />
                </label>
                <label htmlFor="quiet-volume">
                  午休音量（%）
                  <input
                    id="quiet-volume"
                    type="number"
                    min={0}
                    max={100}
                    value={automation.quietVolume}
                    onChange={(event) => setAutomation((current) => ({
                      ...current,
                      quietVolume: Math.max(0, Math.min(100, Number(event.target.value) || 0)),
                    }))}
                  />
                </label>
              </div>
            </div>
            <div className="settings-row">
              <div>
                <span>下班定时自动暂停</span>
                <p>每天到点自动暂停公放播放，避免下班后音箱继续放歌。</p>
              </div>
              <label className="switch-control">
                <input
                  type="checkbox"
                  checked={automation.autoPauseEnabled}
                  onChange={(event) => setAutomation((current) => ({
                    ...current,
                    autoPauseEnabled: event.target.checked,
                  }))}
                />
                <span aria-hidden="true" />
                {automation.autoPauseEnabled ? "已开启" : "关闭"}
              </label>
            </div>
            <div className="settings-row">
              <div>
                <label htmlFor="auto-pause-time">自动暂停时间</label>
                <p>例如 19:00。</p>
              </div>
              <div>
                <input
                  id="auto-pause-time"
                  type="time"
                  value={automation.autoPauseTime}
                  onChange={(event) => setAutomation((current) => ({
                    ...current,
                    autoPauseTime: event.target.value,
                  }))}
                />
              </div>
            </div>
            <div className="settings-row">
              <div>
                <span>下班推送「今日点歌总结」</span>
                <p>每天到点后，自动向今日活跃的飞书/企业微信群发送热门单曲与麦霸榜复盘卡片。</p>
              </div>
              <label className="switch-control">
                <input
                  type="checkbox"
                  checked={automation.dailySummaryEnabled}
                  onChange={(event) => setAutomation((current) => ({
                    ...current,
                    dailySummaryEnabled: event.target.checked,
                  }))}
                />
                <span aria-hidden="true" />
                {automation.dailySummaryEnabled ? "已开启" : "关闭"}
              </label>
            </div>
            <div className="settings-row">
              <div>
                <label htmlFor="automation-blocked-terms">公放禁播黑名单</label>
                <p>每行或逗号分隔一条规则（支持歌名关键词、歌手名或 Spotify URI），命中后聊天群、网页及自动续播均会拦截。</p>
              </div>
              <div>
                <textarea
                  id="automation-blocked-terms"
                  rows={4}
                  placeholder={"例如：\n学猫叫\nspotify:track:xxxx"}
                  value={blockedTermsText}
                  onChange={(event) => {
                    const value = event.target.value;
                    setBlockedTermsText(value);
                    setAutomation((current) => ({
                      ...current,
                      blockedTerms: parseIds(value),
                    }));
                  }}
                />
              </div>
            </div>
            <div className="settings-row">
              <div>
                <span>应用自动化与黑名单</span>
                <p>保存后立即生效，无需重启服务。</p>
              </div>
              <div className="inline-action">
                <span />
                <button
                  type="button"
                  className="primary-action"
                  disabled={automationSaving}
                  onClick={() => void saveAutomation()}
                >
                  {automationSaving
                    ? <LoaderCircle className="spin" size={15} aria-hidden="true" />
                    : <Save size={15} aria-hidden="true" />}
                  保存自动化日程
                </button>
              </div>
            </div>
          </section>
          )}

          {activeSection === "system" && (
          <section
            id="system-panel"
            className="settings-section system-section"
            aria-label="系统信息"
          >
            <dl className="system-values">
              <div><dt>监听地址</dt><dd>{admin.data.bootstrap.host}:{admin.data.bootstrap.port}</dd></div>
              <div><dt>数据目录</dt><dd>{admin.data.bootstrap.dataDir}</dd></div>
              <div><dt>日志目录</dt><dd>{admin.data.bootstrap.logDir}</dd></div>
              <div><dt>应用版本</dt><dd>{admin.data.runtime?.appVersion ?? "—"}</dd></div>
              <div><dt>Node.js</dt><dd>{admin.data.runtime?.nodeVersion ?? "—"}</dd></div>
              <div><dt>运行环境</dt><dd>{admin.data.runtime?.environment ?? "—"}</dd></div>
              <div><dt>运行时间</dt><dd>{formatUptime(admin.data.runtime?.uptimeSeconds)}</dd></div>
            </dl>
          </section>
          )}

          <div className="settings-savebar">
            <div>
              <SlidersHorizontal size={17} aria-hidden="true" />
              <span>
                {dirty
                  ? "更改尚未应用到运行中的服务"
                  : needsPlatformActivation
                    ? "设置已保存，目标平台尚未启用"
                    : admin.data.runtimeApplication?.status === "restart_required"
                      ? "部分运行配置需要重启服务后生效"
                      : "运行配置与已保存设置一致"}
              </span>
            </div>
            <div>
              <button
                className="reset-action"
                type="button"
                disabled={!dirty || saving}
                onClick={resetDraft}
              >
                <RotateCcw size={15} aria-hidden="true" />撤销更改
              </button>
              <button
                className="primary-action"
                type="submit"
                disabled={(!dirty && !needsPlatformActivation) || saving}
              >
                {saving
                  ? <LoaderCircle className="spin" size={16} aria-hidden="true" />
                  : <Save size={16} aria-hidden="true" />}
                {!dirty && needsPlatformActivation ? "重试启用" : "保存并启用"}
              </button>
            </div>
          </div>
        </form>
      </main>
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}
