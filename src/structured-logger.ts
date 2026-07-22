import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";

export type StructuredLogLevel = "info" | "warn" | "error";

export interface StructuredLogInput {
  eventCode: string;
  timestamp?: string;
  component?: string;
  [key: string]: unknown;
}

export interface EventStructuredLogger {
  info(event: StructuredLogInput): void;
  warn?(event: StructuredLogInput): void;
  error(event: StructuredLogInput): void;
}

export interface JsonlStructuredLoggerOptions {
  component: string;
  releaseId: string;
  logDir: string;
  maxFileBytes?: number;
  retentionDays?: number;
  maxTotalBytes?: number;
  now?: () => number;
  pid?: number;
}

const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_RETENTION_DAYS = 14;
const DEFAULT_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const LOG_FILE_PATTERN = /^jukebox-(\d{4}-\d{2}-\d{2})-(\d{3})\.jsonl$/;
const PROCESS_HASH_KEY = randomBytes(32);
const RESERVED_FIELDS = new Set(["timestamp", "level", "component", "eventCode", "releaseId", "pid"]);
const PRIVATE_IDENTIFIER_KEY = /^(?:user|sender|staff|open|union|conversation|chat|message)(?:_?id)$/i;
const SECRET_KEY = /(?:authorization|cookie|password|secret|token|webhook|proxy(?:url|uri)|response(?:body)?|requestbody)/i;
const BODY_KEY = /^(?:body|request_?body|response_?body)$/i;
const ERROR_CODE_KEY = /^error_?codes?$/i;
const SAFE_ERROR_CODE = /^[A-Z0-9_-]{1,40}$/i;
const AUTHORIZATION_TEXT = /\b((?:proxy[-_\s]?)?authorization)\s*[:=]\s*(bearer|basic)\s+[^\s,;|]+/gi;
const BEARER_TEXT = /\bBearer\s+[^\s,;|]+/gi;
const HTTP_URL_TEXT = /\bhttps?:\/\/[^\s\"'<>|]+/gi;
const INLINE_ASSIGNMENT = /([\"']?)\b([A-Za-z][A-Za-z0-9_-]{0,63})\b\1\s*[:=]\s*(?:\"[^\"]*\"|'[^']*'|[^\s,;|&]+)/g;
const INLINE_BODY = /([\"']?)\b((?:spotify[_\s-]*)?(?:request|response)[_\s.-]*(?:body|data|payload))\b\1\s*[:=]\s*[\s\S]*$/i;

/**
 * Synchronous JSONL logger for the single-process Windows deployment.
 * Every write is one append, so log records cannot interleave inside this process.
 */
export class JsonlStructuredLogger implements EventStructuredLogger {
  private readonly now: () => number;
  private readonly pid: number;
  private readonly maxFileBytes: number;
  private readonly retentionDays: number;
  private readonly maxTotalBytes: number;
  private activeDate?: string;
  private activeSequence = 0;
  private activePath?: string;

  constructor(private readonly options: JsonlStructuredLoggerOptions) {
    this.now = options.now ?? Date.now;
    this.pid = options.pid ?? process.pid;
    const configuredMaxFileBytes = positiveInteger(options.maxFileBytes, DEFAULT_MAX_FILE_BYTES);
    this.retentionDays = positiveInteger(options.retentionDays, DEFAULT_RETENTION_DAYS);
    this.maxTotalBytes = positiveInteger(options.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES);
    this.maxFileBytes = Math.min(configuredMaxFileBytes, this.maxTotalBytes);
    mkdirSync(options.logDir, { recursive: true });
    this.prune(undefined);
  }

  info(event: StructuredLogInput): void {
    this.write("info", event);
  }

  warn(event: StructuredLogInput): void {
    this.write("warn", event);
  }

  error(event: StructuredLogInput): void {
    this.write("error", event);
  }

  /** Record only a stable fingerprint for untrusted SDK/third-party output. */
  thirdParty(level: StructuredLogLevel, value: unknown, eventCode = "THIRD_PARTY_OUTPUT"): void {
    this.write(level, {
      eventCode,
      fingerprint: fingerprint(value),
      sourceType: sourceType(value),
    });
  }

  private write(level: StructuredLogLevel, event: StructuredLogInput): void {
    const milliseconds = this.now();
    const timestamp = new Date(milliseconds).toISOString();
    const fields = sanitizeFields(event);
    const record = {
      timestamp,
      level,
      component: safeLabel(this.options.component, "app"),
      eventCode: safeLabel(event.eventCode, "UNSPECIFIED_EVENT"),
      releaseId: safeLabel(this.options.releaseId, "unknown"),
      pid: this.pid,
      ...fields,
    };
    const line = `${JSON.stringify(record)}\n`;

    try {
      const file = this.selectFile(timestamp.slice(0, 10), Buffer.byteLength(line));
      appendFileSync(file, line, { encoding: "utf8", mode: 0o600 });
      this.prune(file);
    } catch {
      // Logging must never terminate the jukebox. Do not echo the rejected payload.
    }
  }

  private selectFile(date: string, incomingBytes: number): string {
    if (this.activeDate !== date) {
      this.activeDate = date;
      this.activeSequence = 0;
      this.activePath = undefined;
    }

    while (true) {
      const candidate = path.join(
        this.options.logDir,
        `jukebox-${date}-${String(this.activeSequence).padStart(3, "0")}.jsonl`,
      );
      const size = existsSync(candidate) ? statSync(candidate).size : 0;
      if (size === 0 || size + incomingBytes <= this.maxFileBytes) {
        this.activePath = candidate;
        return candidate;
      }
      this.activeSequence += 1;
    }
  }

  private prune(activeFile: string | undefined): void {
    const files = this.logFiles();
    const oldestAllowed = this.now() - this.retentionDays * 24 * 60 * 60 * 1_000;
    for (const file of files) {
      if (file.path === activeFile || file.mtimeMs >= oldestAllowed) continue;
      safelyUnlink(file.path);
    }

    const remaining = this.logFiles().sort((left, right) => (
      left.mtimeMs - right.mtimeMs || left.path.localeCompare(right.path)
    ));
    let total = remaining.reduce((sum, file) => sum + file.size, 0);
    for (const file of remaining) {
      if (total <= this.maxTotalBytes) break;
      if (file.path === activeFile) continue;
      safelyUnlink(file.path);
      total -= file.size;
    }
  }

  private logFiles(): Array<{ path: string; size: number; mtimeMs: number }> {
    try {
      return readdirSync(this.options.logDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && LOG_FILE_PATTERN.test(entry.name))
        .flatMap((entry) => {
          const filePath = path.join(this.options.logDir, entry.name);
          try {
            const stats = statSync(filePath);
            return [{ path: filePath, size: stats.size, mtimeMs: stats.mtimeMs }];
          } catch {
            return [];
          }
        });
    } catch {
      return [];
    }
  }
}

function sanitizeFields(input: StructuredLogInput): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(input)
      .filter(([key]) => !RESERVED_FIELDS.has(key))
      .map(([key, value]) => [key, sanitizeValue(key, value, 0)]),
  );
}

function sanitizeValue(key: string, value: unknown, depth: number): unknown {
  if (SECRET_KEY.test(key) || BODY_KEY.test(key)) return "[REDACTED]";
  if (PRIVATE_IDENTIFIER_KEY.test(key)) return hashIdentifier(value);
  if (ERROR_CODE_KEY.test(key)) {
    if (Array.isArray(value)) {
      return value.slice(0, 20).map((item) => sanitizeErrorCode(item));
    }
    return sanitizeErrorCode(value);
  }
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return sanitizeText(value);
  if (depth >= 3) return "[TRUNCATED]";
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeValue("item", item, depth + 1));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .slice(0, 40)
        .map(([nestedKey, nestedValue]) => [
          nestedKey,
          sanitizeValue(nestedKey, nestedValue, depth + 1),
        ]),
    );
  }
  return sanitizeText(String(value)).slice(0, 128);
}

function hashIdentifier(value: unknown): string {
  const normalized = typeof value === "string" ? value : JSON.stringify(value);
  return `hash:${createHash("sha256").update(PROCESS_HASH_KEY).update(normalized ?? "").digest("hex").slice(0, 16)}`;
}

function sanitizeText(value: string): string {
  let sanitized = value.slice(0, 512);
  sanitized = sanitized.replace(
    INLINE_BODY,
    (_match, quote: string, name: string) => `${quote}${name}${quote}=[REDACTED]`,
  );
  sanitized = sanitized.replace(
    AUTHORIZATION_TEXT,
    (_match, name: string, scheme: string) => `${name}=${scheme} [REDACTED]`,
  );
  sanitized = sanitized.replace(BEARER_TEXT, "Bearer [REDACTED]");
  sanitized = sanitized.replace(HTTP_URL_TEXT, sanitizeUrlText);
  sanitized = sanitized.replace(
    INLINE_ASSIGNMENT,
    (match, quote: string, name: string) => (
      isSensitiveAssignmentName(name)
        ? `${quote}${name}${quote}=[REDACTED]`
        : match
    ),
  );
  return sanitized.slice(0, 512);
}

function sanitizeErrorCode(value: unknown): string {
  return typeof value === "string" && SAFE_ERROR_CODE.test(value)
    ? value
    : "[REDACTED]";
}

function sanitizeUrlText(rawValue: string): string {
  const { urlText, suffix } = splitUrlSuffix(rawValue);
  let url: URL;
  try {
    url = new URL(urlText);
  } catch {
    return `[URL_REDACTED]${suffix}`;
  }

  url.username = "";
  url.password = "";
  for (const key of [...new Set(url.searchParams.keys())]) {
    if (isSensitiveName(key)) url.searchParams.set(key, "[REDACTED]");
  }

  const fragment = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
  if (fragment.includes("=")) {
    const fragmentParameters = new URLSearchParams(fragment);
    let changed = false;
    for (const key of [...new Set(fragmentParameters.keys())]) {
      if (!isSensitiveName(key)) continue;
      fragmentParameters.set(key, "[REDACTED]");
      changed = true;
    }
    if (changed) url.hash = fragmentParameters.toString();
  }

  return `${url.toString()}${suffix}`;
}

function splitUrlSuffix(value: string): { urlText: string; suffix: string } {
  let end = value.length;
  while (end > 0 && /[\]),.;!?}]/.test(value[end - 1] ?? "")) end -= 1;
  return { urlText: value.slice(0, end), suffix: value.slice(end) };
}

function isSensitiveAssignmentName(value: string): boolean {
  const normalized = normalizeName(value);
  if (normalized === "proxy" || normalized === "proxy_url" || normalized === "proxy_uri") {
    return false;
  }
  return isSensitiveNormalizedName(normalized);
}

function isSensitiveName(value: string): boolean {
  return isSensitiveNormalizedName(normalizeName(value));
}

function isSensitiveNormalizedName(value: string): boolean {
  return value === "token"
    || value.endsWith("_token")
    || value === "secret"
    || value.endsWith("_secret")
    || value === "password"
    || value.endsWith("_password")
    || value === "passwd"
    || value === "api_key"
    || value.endsWith("_api_key")
    || value === "apikey"
    || value === "webhook"
    || value.endsWith("_webhook")
    || value.startsWith("webhook_")
    || value.includes("_webhook_")
    || value === "secret_key"
    || value === "authorization"
    || value === "proxy_authorization"
    || value === "proxy"
    || value === "proxy_url"
    || value === "proxy_uri"
    || value === "proxy_user"
    || value === "proxy_username"
    || value === "proxy_pass"
    || value === "proxy_credential"
    || value === "proxy_credentials"
    || value === "body"
    || value === "request_body"
    || value === "response_body"
    || value === "signature"
    || value === "sig";
}

function normalizeName(value: string): string {
  return value
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function fingerprint(value: unknown): string {
  let material: string;
  try {
    material = value instanceof Error
      ? `${value.name}:${String((value as NodeJS.ErrnoException).code ?? "")}:${value.message}:${value.stack ?? ""}`
      : JSON.stringify(value) ?? String(value);
  } catch {
    material = Object.prototype.toString.call(value);
  }
  return createHash("sha256").update(PROCESS_HASH_KEY).update(material).digest("hex").slice(0, 24);
}

function sourceType(value: unknown): string {
  if (value instanceof Error) return safeLabel(value.name, "Error");
  if (value === null) return "null";
  return typeof value;
}

function safeLabel(value: string, fallback: string): string {
  const normalized = value.trim().replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 96);
  return normalized || fallback;
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function safelyUnlink(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // Another logger/process may have already pruned the file.
  }
}
