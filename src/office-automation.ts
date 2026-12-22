import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import type { OfficeAutomationSettings } from "./control-api.js";
import type { SpotifyPlaybackState, SpotifyQueue } from "./spotify-types.js";

const AUTOMATION_FILE_NAME = "automation-settings.json";
const AUTO_DJ_COOLDOWN_MS = 5 * 60 * 1_000;
const AUTO_PAUSE_SUPPRESS_DJ_MS = 30 * 60 * 1_000;
const HH_MM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const DEFAULT_OFFICE_AUTOMATION_SETTINGS: OfficeAutomationSettings = {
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

export class AutomationValidationError extends Error {
  readonly code = "INVALID_AUTOMATION_SETTINGS";

  constructor(message: string) {
    super(message);
    this.name = "AutomationValidationError";
  }
}

export function parseOfficeAutomationSettings(value: unknown): OfficeAutomationSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AutomationValidationError("自动化配置必须是 JSON 对象。");
  }
  const record = value as Record<string, unknown>;
  const allowedKeys = new Set([
    "autoDjEnabled",
    "autoDjMood",
    "quietHoursEnabled",
    "quietStart",
    "quietEnd",
    "quietVolume",
    "autoPauseEnabled",
    "autoPauseTime",
    "dailySummaryEnabled",
    "blockedTerms",
  ]);
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) {
      throw new AutomationValidationError(`自动化配置包含未知字段 ${key}。`);
    }
  }

  const autoDjEnabled = expectBoolean(record.autoDjEnabled, "autoDjEnabled");
  const autoDjMood = expectMood(record.autoDjMood, "autoDjMood");
  const quietHoursEnabled = expectBoolean(record.quietHoursEnabled, "quietHoursEnabled");
  const quietStart = expectTime(record.quietStart, "quietStart");
  const quietEnd = expectTime(record.quietEnd, "quietEnd");
  const quietVolume = expectInteger(record.quietVolume, "quietVolume", 0, 100);
  const autoPauseEnabled = expectBoolean(record.autoPauseEnabled, "autoPauseEnabled");
  const autoPauseTime = expectTime(record.autoPauseTime, "autoPauseTime");
  const dailySummaryEnabled = record.dailySummaryEnabled === undefined
    ? DEFAULT_OFFICE_AUTOMATION_SETTINGS.dailySummaryEnabled
    : expectBoolean(record.dailySummaryEnabled, "dailySummaryEnabled");
  const blockedTerms = record.blockedTerms === undefined
    ? []
    : expectBlockedTerms(record.blockedTerms, "blockedTerms");

  return {
    autoDjEnabled,
    autoDjMood,
    quietHoursEnabled,
    quietStart,
    quietEnd,
    quietVolume,
    autoPauseEnabled,
    autoPauseTime,
    dailySummaryEnabled,
    blockedTerms,
  };
}

export function automationDefaultsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): OfficeAutomationSettings {
  const boolOr = (raw: string | undefined, fallback: boolean): boolean => {
    const v = raw?.trim().toLowerCase();
    if (!v) return fallback;
    if (["true", "1", "yes", "on"].includes(v)) return true;
    if (["false", "0", "no", "off"].includes(v)) return false;
    return fallback;
  };
  const timeOr = (raw: string | undefined, fallback: string): string => {
    const v = raw?.trim();
    return v && HH_MM_PATTERN.test(v) ? v : fallback;
  };
  const volRaw = Number(env.QUIET_VOLUME);
  const quietVolume = Number.isInteger(volRaw) && volRaw >= 0 && volRaw <= 100
    ? volRaw
    : DEFAULT_OFFICE_AUTOMATION_SETTINGS.quietVolume;
  const moodRaw = env.AUTO_DJ_MOOD?.trim();

  return {
    autoDjEnabled: boolOr(env.AUTO_DJ_ENABLED, DEFAULT_OFFICE_AUTOMATION_SETTINGS.autoDjEnabled),
    autoDjMood: moodRaw && moodRaw.length <= 40 ? moodRaw : DEFAULT_OFFICE_AUTOMATION_SETTINGS.autoDjMood,
    quietHoursEnabled: boolOr(env.QUIET_HOURS_ENABLED, DEFAULT_OFFICE_AUTOMATION_SETTINGS.quietHoursEnabled),
    quietStart: timeOr(env.QUIET_START, DEFAULT_OFFICE_AUTOMATION_SETTINGS.quietStart),
    quietEnd: timeOr(env.QUIET_END, DEFAULT_OFFICE_AUTOMATION_SETTINGS.quietEnd),
    quietVolume,
    autoPauseEnabled: boolOr(env.AUTO_PAUSE_ENABLED, DEFAULT_OFFICE_AUTOMATION_SETTINGS.autoPauseEnabled),
    autoPauseTime: timeOr(env.AUTO_PAUSE_TIME, DEFAULT_OFFICE_AUTOMATION_SETTINGS.autoPauseTime),
    dailySummaryEnabled: boolOr(
      env.DAILY_SUMMARY_ENABLED,
      DEFAULT_OFFICE_AUTOMATION_SETTINGS.dailySummaryEnabled,
    ),
    blockedTerms: (env.BLOCKED_TERMS ?? "")
      .split(/[\n,，]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item.length <= 80)
      .slice(0, 100),
  };
}

export class OfficeAutomationStore {
  readonly filePath: string;
  private current: OfficeAutomationSettings;
  private initialized = false;

  constructor(
    private readonly dataDir: string,
    defaults: OfficeAutomationSettings = automationDefaultsFromEnv(),
  ) {
    this.filePath = path.join(dataDir, AUTOMATION_FILE_NAME);
    this.current = { ...defaults };
  }

  async initialize(): Promise<OfficeAutomationSettings> {
    if (this.initialized) return { ...this.current };
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = parseOfficeAutomationSettings(JSON.parse(raw));
      this.current = parsed;
    } catch {
      // Missing or malformed file falls back safely to defaults.
    }
    this.initialized = true;
    return { ...this.current };
  }

  getCurrentSettings(): OfficeAutomationSettings {
    return {
      ...this.current,
      blockedTerms: [...this.current.blockedTerms],
    };
  }

  async getSettings(): Promise<OfficeAutomationSettings> {
    if (!this.initialized) await this.initialize();
    return this.getCurrentSettings();
  }

  async updateSettings(value: unknown): Promise<OfficeAutomationSettings> {
    if (!this.initialized) await this.initialize();
    const next = parseOfficeAutomationSettings(value);
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await mkdir(this.dataDir, { recursive: true });
    await writeFile(tempPath, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(tempPath, this.filePath);
    this.current = next;
    return { ...next };
  }
}

export interface AutomationSpotifyPort {
  isAuthorized(): boolean;
  getPlaybackState(): Promise<SpotifyPlaybackState | undefined>;
  getQueue(): Promise<SpotifyQueue>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  setVolume(percent: number): Promise<void>;
}

export interface AutomationJukeboxPort {
  queueRandomForWeb(requestedByName?: string): Promise<unknown>;
  queuePlaylistForWeb(query: string, requestedByName?: string): Promise<unknown>;
}

export interface AutomationLogger {
  info(event: { eventCode: string; [key: string]: unknown }): void;
  warn(event: { eventCode: string; [key: string]: unknown }): void;
}

export interface OfficeAutomationRunnerOptions {
  store: Pick<OfficeAutomationStore, "getSettings">;
  spotify: AutomationSpotifyPort;
  jukebox: AutomationJukeboxPort;
  onDailySummary?: (now: Date) => Promise<void>;
  logger?: AutomationLogger;
  now?: () => Date;
}

/**
 * Periodically evaluates office schedule automation:
 * - Off-work auto-pause at a configured daily HH:MM
 * - Lunch / quiet-hours automatic volume ducking & restoration
 * - Auto-DJ queueing when playback is idle and queue is empty
 */
export class OfficeAutomationRunner {
  private timer: ReturnType<typeof setInterval> | undefined;
  private runningTick = false;
  private lastAutoPauseDate: string | null = null;
  private lastAutoPauseAtMs: number | null = null;
  private quietSavedVolume: number | null = null;
  private lastAutoDjAtMs = 0;

  constructor(private readonly options: OfficeAutomationRunnerOptions) {}

  start(intervalMs = 30_000): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Overtime mode: skip today's scheduled auto-pause without changing tomorrow's schedule. */
  skipTodayAutoPause(overrideNow?: Date): void {
    const now = overrideNow ?? this.options.now?.() ?? new Date();
    this.lastAutoPauseDate = formatDayKey(now);
    this.options.logger?.info({
      eventCode: "OFFICE_AUTOMATION_AUTO_PAUSE_SKIPPED_TODAY",
      date: this.lastAutoPauseDate,
    });
  }

  restoreTodayAutoPause(overrideNow?: Date): void {
    const now = overrideNow ?? this.options.now?.() ?? new Date();
    if (this.lastAutoPauseDate === formatDayKey(now)) {
      this.lastAutoPauseDate = null;
    }
  }

  isTodayAutoPauseSkipped(overrideNow?: Date): boolean {
    const now = overrideNow ?? this.options.now?.() ?? new Date();
    return this.lastAutoPauseDate === formatDayKey(now);
  }

  async tick(overrideNow?: Date): Promise<void> {
    if (this.runningTick) return;
    if (!this.options.spotify.isAuthorized()) return;
    this.runningTick = true;

    try {
      const settings = await this.options.store.getSettings();
      if (
        !settings.autoDjEnabled
        && !settings.quietHoursEnabled
        && !settings.autoPauseEnabled
        && !settings.dailySummaryEnabled
      ) {
        return;
      }

      const now = overrideNow ?? this.options.now?.() ?? new Date();
      const nowMs = now.getTime();
      const dayKey = formatDayKey(now);
      const currentMinutes = now.getHours() * 60 + now.getMinutes();

      const playback = await this.options.spotify.getPlaybackState().catch(() => undefined);

      // 1. Daily off-work auto-pause & optional daily summary (triggers once within a 2-minute window).
      if ((settings.autoPauseEnabled || settings.dailySummaryEnabled) && this.lastAutoPauseDate !== dayKey) {
        const targetMinutes = parseTimeMinutes(settings.autoPauseTime);
        if (currentMinutes >= targetMinutes && currentMinutes <= targetMinutes + 2) {
          this.lastAutoPauseDate = dayKey;
          if (settings.autoPauseEnabled) {
            this.lastAutoPauseAtMs = nowMs;
            if (playback?.is_playing) {
              await this.options.spotify.pause();
              this.options.logger?.info({
                eventCode: "OFFICE_AUTOMATION_AUTO_PAUSED",
                time: settings.autoPauseTime,
              });
            }
          }
          if (settings.dailySummaryEnabled && this.options.onDailySummary) {
            await this.options.onDailySummary(now).catch(() => undefined);
            this.options.logger?.info({
              eventCode: "OFFICE_AUTOMATION_DAILY_SUMMARY_SENT",
              time: settings.autoPauseTime,
            });
          }
          if (settings.autoPauseEnabled) return;
        }
      }

      // 2. Quiet-hours volume ducking & restoration.
      if (settings.quietHoursEnabled) {
        const startMin = parseTimeMinutes(settings.quietStart);
        const endMin = parseTimeMinutes(settings.quietEnd);
        const inQuiet = isMinuteInWindow(currentMinutes, startMin, endMin);
        const currentVolume = playback?.device?.volume_percent;

        if (inQuiet && this.quietSavedVolume === null && typeof currentVolume === "number") {
          if (currentVolume > settings.quietVolume) {
            this.quietSavedVolume = currentVolume;
            await this.options.spotify.setVolume(settings.quietVolume);
            this.options.logger?.info({
              eventCode: "OFFICE_AUTOMATION_QUIET_VOLUME_SET",
              previousVolume: currentVolume,
              quietVolume: settings.quietVolume,
            });
          }
        } else if (!inQuiet && this.quietSavedVolume !== null) {
          const restore = this.quietSavedVolume;
          this.quietSavedVolume = null;
          await this.options.spotify.setVolume(restore).catch(() => undefined);
          this.options.logger?.info({
            eventCode: "OFFICE_AUTOMATION_QUIET_VOLUME_RESTORED",
            volume: restore,
          });
        }
      } else if (this.quietSavedVolume !== null) {
        this.quietSavedVolume = null;
      }

      // 3. Auto-DJ when playback is idle and queue is empty.
      if (settings.autoDjEnabled) {
        const recentlyAutoPaused = this.lastAutoPauseAtMs !== null
          && nowMs - this.lastAutoPauseAtMs < AUTO_PAUSE_SUPPRESS_DJ_MS;
        const onCooldown = nowMs - this.lastAutoDjAtMs < AUTO_DJ_COOLDOWN_MS;
        if (!recentlyAutoPaused && !onCooldown && playback && !playback.is_playing && playback.device?.id) {
          const queue = await this.options.spotify.getQueue().catch(() => undefined);
          if (queue && queue.queue.length === 0) {
            this.lastAutoDjAtMs = nowMs;
            let queued = false;
            try {
              await this.options.jukebox.queueRandomForWeb("自动续播");
              queued = true;
            } catch {
              try {
                await this.options.jukebox.queuePlaylistForWeb(settings.autoDjMood, "自动续播");
                queued = true;
              } catch {
                // Best-effort Auto-DJ.
              }
            }
            if (queued) {
              await this.options.spotify.resume().catch(() => undefined);
              this.options.logger?.info({
                eventCode: "OFFICE_AUTOMATION_AUTO_DJ_QUEUED",
                mood: settings.autoDjMood,
              });
            }
          }
        }
      }
    } catch {
      // Background automation must never interrupt core jukebox service.
    } finally {
      this.runningTick = false;
    }
  }
}

export function isMinuteInWindow(current: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

function parseTimeMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map((part) => Number(part));
  return (h ?? 0) * 60 + (m ?? 0);
}

function formatDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function expectBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new AutomationValidationError(`${field} 必须是布尔值。`);
  return value;
}

function expectTime(value: unknown, field: string): string {
  if (typeof value !== "string" || !HH_MM_PATTERN.test(value.trim())) {
    throw new AutomationValidationError(`${field} 必须是 HH:MM（24 小时制）格式。`);
  }
  return value.trim();
}

function expectInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new AutomationValidationError(`${field} 必须是 ${min} 到 ${max} 之间的整数。`);
  }
  return value;
}

function expectMood(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 40) {
    throw new AutomationValidationError(`${field} 必须是 1 到 40 字的氛围歌单名称。`);
  }
  return value.trim();
}

function expectBlockedTerms(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new AutomationValidationError(`${field} 必须是字符串数组。`);
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      throw new AutomationValidationError(`${field} 中的每一项都必须是字符串。`);
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > 80) {
      throw new AutomationValidationError(`${field} 单条规则不能超过 80 个字符。`);
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(trimmed);
    if (normalized.length > 100) {
      throw new AutomationValidationError(`${field} 最多支持 100 条黑名单规则。`);
    }
  }
  return normalized;
}
