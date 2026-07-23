import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

import {
  RUNTIME_SETTINGS_SCHEMA_VERSION,
  createInheritedRuntimeSecretOverrides,
  parseRuntimeSecretOverrides,
  type RuntimeSecretOverrides,
} from "./runtime-settings.js";

export const ADMIN_SECRETS_FILE_NAME = "admin-secrets.dpapi.json";

const MAX_PROCESS_OUTPUT_BYTES = 1024 * 1024;
const DPAPI_PROTECTION = "windows-dpapi-current-user" as const;

const PROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Security",
  "$plain = [Console]::In.ReadToEnd()",
  "$bytes = [Text.Encoding]::UTF8.GetBytes($plain)",
  "$protected = [Security.Cryptography.ProtectedData]::Protect(",
  "  $bytes,",
  "  $null,",
  "  [Security.Cryptography.DataProtectionScope]::CurrentUser",
  ")",
  "[Console]::Out.Write([Convert]::ToBase64String($protected))",
].join("\n");

const UNPROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Security",
  "$encoded = [Console]::In.ReadToEnd()",
  "$protected = [Convert]::FromBase64String($encoded)",
  "$bytes = [Security.Cryptography.ProtectedData]::Unprotect(",
  "  $protected,",
  "  $null,",
  "  [Security.Cryptography.DataProtectionScope]::CurrentUser",
  ")",
  "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes))",
].join("\n");

interface ProtectedSecretEnvelope {
  schemaVersion: typeof RUNTIME_SETTINGS_SCHEMA_VERSION;
  protection: typeof DPAPI_PROTECTION;
  payload: string;
}

interface SecretDocument {
  schemaVersion: typeof RUNTIME_SETTINGS_SCHEMA_VERSION;
  overrides: RuntimeSecretOverrides;
}

export interface SecretProtector {
  protect(plaintext: string): Promise<string>;
  unprotect(protectedValue: string): Promise<string>;
}

export interface DpapiCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface DpapiCommandRunner {
  run(
    executable: string,
    args: readonly string[],
    stdin: string,
  ): Promise<DpapiCommandResult>;
}

export interface WindowsDpapiSecretProtectorOptions {
  platform?: NodeJS.Platform;
  powershellExecutable?: string;
  runner?: DpapiCommandRunner;
}

export type SecretProtectionErrorCode =
  | "DPAPI_UNAVAILABLE"
  | "DPAPI_PROTECT_FAILED"
  | "DPAPI_UNPROTECT_FAILED";

export class SecretProtectionError extends Error {
  constructor(
    readonly code: SecretProtectionErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SecretProtectionError";
  }
}

export type SecretStoreErrorCode =
  | "SECRET_STORE_READ_FAILED"
  | "SECRET_STORE_INVALID"
  | "SECRET_STORE_DECRYPT_FAILED"
  | "SECRET_STORE_WRITE_FAILED";

export class SecretStoreError extends Error {
  constructor(
    readonly code: SecretStoreErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SecretStoreError";
  }
}

export class WindowsDpapiSecretProtector implements SecretProtector {
  private readonly platform: NodeJS.Platform;
  private readonly powershellExecutable: string;
  private readonly runner: DpapiCommandRunner;

  constructor(options: WindowsDpapiSecretProtectorOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.powershellExecutable = options.powershellExecutable
      ?? defaultPowerShellExecutable(this.platform);
    this.runner = options.runner ?? childProcessRunner;
  }

  async protect(plaintext: string): Promise<string> {
    this.assertWindows();
    return this.runDpapi("protect", PROTECT_SCRIPT, plaintext);
  }

  async unprotect(protectedValue: string): Promise<string> {
    this.assertWindows();
    return this.runDpapi("unprotect", UNPROTECT_SCRIPT, protectedValue);
  }

  private assertWindows(): void {
    if (this.platform === "win32") return;
    throw new SecretProtectionError(
      "DPAPI_UNAVAILABLE",
      "Windows DPAPI 仅能在 Windows 上使用；当前平台无法读写 Web 管理密钥。",
    );
  }

  private async runDpapi(
    operation: "protect" | "unprotect",
    script: string,
    stdin: string,
  ): Promise<string> {
    const encodedScript = Buffer.from(script, "utf16le").toString("base64");
    let result: DpapiCommandResult;
    try {
      result = await this.runner.run(
        this.powershellExecutable,
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-EncodedCommand",
          encodedScript,
        ],
        stdin,
      );
    } catch (error) {
      throw new SecretProtectionError(
        operation === "protect" ? "DPAPI_PROTECT_FAILED" : "DPAPI_UNPROTECT_FAILED",
        operation === "protect"
          ? "无法调用 Windows DPAPI 加密管理密钥。"
          : "无法调用 Windows DPAPI 解密管理密钥；密钥可能由另一用户或机器生成。",
        { cause: safeProcessCause(error) },
      );
    }

    if (result.exitCode !== 0) {
      const exitCode = result.exitCode === null ? "signal" : String(result.exitCode);
      throw new SecretProtectionError(
        operation === "protect" ? "DPAPI_PROTECT_FAILED" : "DPAPI_UNPROTECT_FAILED",
        operation === "protect"
          ? `Windows DPAPI 加密失败（退出状态 ${exitCode}）。`
          : `Windows DPAPI 解密失败（退出状态 ${exitCode}）；密钥可能由另一用户或机器生成，或密钥文件已损坏。`,
      );
    }

    const output = result.stdout.trim();
    if (!output && operation === "protect") {
      throw new SecretProtectionError(
        "DPAPI_PROTECT_FAILED",
        "Windows DPAPI 加密失败：PowerShell 未返回加密结果。",
      );
    }
    return operation === "protect" ? output : result.stdout;
  }
}

function defaultPowerShellExecutable(platform: NodeJS.Platform): string {
  if (platform !== "win32") return "powershell.exe";
  const windowsRoot = process.env.SystemRoot?.trim()
    || process.env.WINDIR?.trim()
    || "C:\\Windows";
  return path.win32.join(
    windowsRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
}

export interface DpapiSecretStoreOptions {
  protector?: SecretProtector;
  fileName?: string;
}

export class DpapiSecretStore {
  readonly filePath: string;
  private readonly protector: SecretProtector;

  constructor(
    private readonly dataDir: string,
    options: DpapiSecretStoreOptions = {},
  ) {
    this.filePath = path.join(dataDir, options.fileName ?? ADMIN_SECRETS_FILE_NAME);
    this.protector = options.protector ?? new WindowsDpapiSecretProtector();
  }

  async load(): Promise<RuntimeSecretOverrides> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return createInheritedRuntimeSecretOverrides();
      }
      throw new SecretStoreError(
        "SECRET_STORE_READ_FAILED",
        "无法读取 Web 管理密钥文件。",
        { cause: safeFileCause(error) },
      );
    }

    const envelope = parseEnvelope(raw);
    let plaintext: string;
    try {
      plaintext = await this.protector.unprotect(envelope.payload);
    } catch (error) {
      const reason = error instanceof SecretProtectionError ? `（${error.code}）` : "";
      throw new SecretStoreError(
        "SECRET_STORE_DECRYPT_FAILED",
        `无法解密 Web 管理密钥${reason}；请确认服务仍由创建该密钥的 Windows 用户在原机器上运行。`,
        { cause: safeProtectionCause(error) },
      );
    }

    try {
      const value: unknown = JSON.parse(plaintext);
      const document = objectAt(value);
      if (document.schemaVersion !== RUNTIME_SETTINGS_SCHEMA_VERSION) {
        throw new Error("unsupported schema version");
      }
      assertExactKeys(document, ["schemaVersion", "overrides"]);
      return parseRuntimeSecretOverrides(document.overrides);
    } catch (error) {
      throw new SecretStoreError(
        "SECRET_STORE_INVALID",
        "解密后的 Web 管理密钥结构无效；密钥文件可能已损坏。",
        { cause: safeParseCause(error) },
      );
    }
  }

  async save(overrides: RuntimeSecretOverrides): Promise<void> {
    const normalized = parseRuntimeSecretOverrides(overrides);
    const document: SecretDocument = {
      schemaVersion: RUNTIME_SETTINGS_SCHEMA_VERSION,
      overrides: normalized,
    };
    let payload: string;
    try {
      payload = await this.protector.protect(JSON.stringify(document));
    } catch (error) {
      if (error instanceof SecretProtectionError) throw error;
      throw new SecretStoreError(
        "SECRET_STORE_WRITE_FAILED",
        "无法加密 Web 管理密钥。",
        { cause: safeProtectionCause(error) },
      );
    }

    const envelope: ProtectedSecretEnvelope = {
      schemaVersion: RUNTIME_SETTINGS_SCHEMA_VERSION,
      protection: DPAPI_PROTECTION,
      payload,
    };
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await mkdir(this.dataDir, { recursive: true });
      await writeFile(temporaryPath, `${JSON.stringify(envelope, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw new SecretStoreError(
        "SECRET_STORE_WRITE_FAILED",
        "无法原子写入 Web 管理密钥文件。",
        { cause: safeFileCause(error) },
      );
    }
  }
}

const childProcessRunner: DpapiCommandRunner = {
  run(executable, args, stdin) {
    return new Promise<DpapiCommandResult>((resolve, reject) => {
      const child = spawn(executable, [...args], {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";
      let outputBytes = 0;
      let settled = false;

      const rejectOnce = (error: Error): void => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(error);
      };
      const collect = (chunk: Buffer, target: "stdout" | "stderr"): void => {
        outputBytes += chunk.byteLength;
        if (outputBytes > MAX_PROCESS_OUTPUT_BYTES) {
          rejectOnce(new Error("PowerShell output exceeded the safe limit"));
          return;
        }
        if (target === "stdout") stdout += chunk.toString("utf8");
        else stderr += chunk.toString("utf8");
      };

      child.stdout.on("data", (chunk: Buffer) => collect(chunk, "stdout"));
      child.stderr.on("data", (chunk: Buffer) => collect(chunk, "stderr"));
      child.on("error", (error) => rejectOnce(new Error("PowerShell could not be started", {
        cause: error,
      })));
      child.on("close", (exitCode) => {
        if (settled) return;
        settled = true;
        resolve({ exitCode, stdout, stderr });
      });
      child.stdin.on("error", () => {
        // A failed process can close stdin before Node finishes writing. The
        // close/error event above reports the operation without echoing input.
      });
      child.stdin.end(stdin, "utf8");
    });
  },
};

function parseEnvelope(raw: string): ProtectedSecretEnvelope {
  try {
    const value: unknown = JSON.parse(raw);
    const envelope = objectAt(value);
    assertExactKeys(envelope, ["schemaVersion", "protection", "payload"]);
    if (
      envelope.schemaVersion !== RUNTIME_SETTINGS_SCHEMA_VERSION
      || envelope.protection !== DPAPI_PROTECTION
      || typeof envelope.payload !== "string"
      || !envelope.payload
    ) {
      throw new Error("invalid protected envelope");
    }
    return envelope as unknown as ProtectedSecretEnvelope;
  } catch (error) {
    throw new SecretStoreError(
      "SECRET_STORE_INVALID",
      "Web 管理密钥文件结构无效；不会尝试解密。",
      { cause: safeParseCause(error) },
    );
  }
}

function objectAt(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected object");
  }
  return value as Record<string, unknown>;
}

function assertExactKeys(record: Record<string, unknown>, keys: readonly string[]): void {
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error("unexpected object keys");
  }
}

function safeProcessCause(error: unknown): Error {
  const code = isNodeError(error) && typeof error.code === "string" ? error.code : "UNKNOWN";
  return new Error(`PowerShell process error (${code})`);
}

function safeFileCause(error: unknown): Error {
  const code = isNodeError(error) && typeof error.code === "string" ? error.code : "UNKNOWN";
  return new Error(`file system error (${code})`);
}

function safeProtectionCause(error: unknown): Error {
  const code = error instanceof SecretProtectionError ? error.code : "UNKNOWN";
  return new Error(`secret protection error (${code})`);
}

function safeParseCause(error: unknown): Error {
  const name = error instanceof Error && error.name ? error.name : "UNKNOWN";
  return new Error(`secret document parse error (${name})`);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
