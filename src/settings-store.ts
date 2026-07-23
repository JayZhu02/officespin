import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  DpapiSecretStore,
  type SecretProtector,
} from "./dpapi-secret-store.js";
import {
  RUNTIME_SETTINGS_SCHEMA_VERSION,
  createInheritedRuntimeSettingsOverrides,
  createRuntimeSettingsView,
  mergeRuntimeSecretOverrides,
  mergeRuntimeSettingsOverrides,
  parseRuntimeSettingsOverrides,
  resolveRuntimeSettings,
  runtimeSettingsEnvironmentFromProcessEnv,
  type RuntimeSecretOverrides,
  type RuntimeSettings,
  type RuntimeSettingsEnvironment,
  type RuntimeSettingsOverrides,
  type RuntimeSettingsUpdateRequest,
  type RuntimeSettingsView,
} from "./runtime-settings.js";

export const ADMIN_SETTINGS_FILE_NAME = "admin-settings.json";

interface StoredAdminSettings {
  schemaVersion: typeof RUNTIME_SETTINGS_SCHEMA_VERSION;
  revision: number;
  settings: RuntimeSettingsOverrides;
}

export interface SettingsStoreOptions {
  environment?: RuntimeSettingsEnvironment;
  secretProtector?: SecretProtector;
  settingsFileName?: string;
  secretsFileName?: string;
}

export type SettingsStoreErrorCode =
  | "SETTINGS_READ_FAILED"
  | "SETTINGS_INVALID"
  | "SETTINGS_WRITE_FAILED"
  | "SETTINGS_ROLLBACK_FAILED";

export class SettingsStoreError extends Error {
  constructor(
    readonly code: SettingsStoreErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SettingsStoreError";
  }
}

export class SettingsRevisionConflictError extends Error {
  readonly code = "SETTINGS_REVISION_CONFLICT";

  constructor(
    readonly expectedRevision: number,
    readonly actualRevision: number,
  ) {
    super(`设置版本已变化：请求版本 ${expectedRevision}，当前版本 ${actualRevision}。`);
    this.name = "SettingsRevisionConflictError";
  }
}

export class SettingsStore {
  readonly filePath: string;
  private readonly environment: RuntimeSettingsEnvironment;
  private readonly secretStore: DpapiSecretStore;
  private document?: StoredAdminSettings;
  private secretOverrides?: RuntimeSecretOverrides;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly dataDir: string,
    options: SettingsStoreOptions = {},
  ) {
    this.filePath = path.join(dataDir, options.settingsFileName ?? ADMIN_SETTINGS_FILE_NAME);
    this.environment = options.environment ?? runtimeSettingsEnvironmentFromProcessEnv();
    this.secretStore = new DpapiSecretStore(dataDir, {
      protector: options.secretProtector,
      fileName: options.secretsFileName,
    });
  }

  async initialize(): Promise<RuntimeSettingsView> {
    const [document, secretOverrides] = await Promise.all([
      this.loadDocument(),
      this.secretStore.load(),
    ]);
    this.document = document;
    this.secretOverrides = secretOverrides;
    return this.viewFor(document, secretOverrides);
  }

  async getView(): Promise<RuntimeSettingsView> {
    await this.ensureInitialized();
    return this.viewFor(this.document!, this.secretOverrides!);
  }

  /**
   * Returns secret values for in-process integration construction. This object
   * must never be serialized into an HTTP response; use getView() for APIs.
   */
  async resolveForRuntime(): Promise<RuntimeSettings> {
    await this.ensureInitialized();
    return resolveRuntimeSettings(
      this.document!.settings,
      this.secretOverrides!,
      this.environment,
    );
  }

  update(request: RuntimeSettingsUpdateRequest): Promise<RuntimeSettingsView> {
    const operation = this.mutationQueue.then(() => this.updateSerialized(request));
    this.mutationQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async updateSerialized(
    request: RuntimeSettingsUpdateRequest,
  ): Promise<RuntimeSettingsView> {
    await this.ensureInitialized();
    validateExpectedRevision(request.expectedRevision);
    const currentDocument = this.document!;
    const currentSecrets = this.secretOverrides!;
    if (request.expectedRevision !== currentDocument.revision) {
      throw new SettingsRevisionConflictError(
        request.expectedRevision,
        currentDocument.revision,
      );
    }

    const nextSettings = request.settings === undefined
      ? currentDocument.settings
      : mergeRuntimeSettingsOverrides(currentDocument.settings, request.settings);
    const nextSecrets = request.secrets === undefined
      ? currentSecrets
      : mergeRuntimeSecretOverrides(currentSecrets, request.secrets);
    const settingsChanged = !structurallyEqual(currentDocument.settings, nextSettings);
    const secretsChanged = !structurallyEqual(currentSecrets, nextSecrets);
    if (!settingsChanged && !secretsChanged) {
      return this.viewFor(currentDocument, currentSecrets);
    }
    if (currentDocument.revision === Number.MAX_SAFE_INTEGER) {
      throw new SettingsStoreError(
        "SETTINGS_WRITE_FAILED",
        "设置版本号已达到安全上限，无法继续保存。",
      );
    }

    const nextDocument: StoredAdminSettings = {
      schemaVersion: RUNTIME_SETTINGS_SCHEMA_VERSION,
      revision: currentDocument.revision + 1,
      settings: nextSettings,
    };

    if (secretsChanged) await this.secretStore.save(nextSecrets);
    try {
      await this.saveDocument(nextDocument);
    } catch (error) {
      if (secretsChanged) {
        try {
          await this.secretStore.save(currentSecrets);
        } catch (rollbackError) {
          throw new SettingsStoreError(
            "SETTINGS_ROLLBACK_FAILED",
            "非秘密设置保存失败，且密钥回滚也失败；磁盘设置可能不一致，请停止服务后检查数据目录。",
            {
              cause: new AggregateError(
                [safeSettingsCause(error), safeSettingsCause(rollbackError)],
                "settings and secret rollback failed",
              ),
            },
          );
        }
      }
      throw error;
    }

    this.document = nextDocument;
    this.secretOverrides = nextSecrets;
    return this.viewFor(nextDocument, nextSecrets);
  }

  private async ensureInitialized(): Promise<void> {
    if (this.document && this.secretOverrides) return;
    await this.initialize();
  }

  private async loadDocument(): Promise<StoredAdminSettings> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return {
          schemaVersion: RUNTIME_SETTINGS_SCHEMA_VERSION,
          revision: 0,
          settings: createInheritedRuntimeSettingsOverrides(),
        };
      }
      throw new SettingsStoreError(
        "SETTINGS_READ_FAILED",
        "无法读取 Web 管理设置文件。",
        { cause: safeFileCause(error) },
      );
    }

    try {
      const value: unknown = JSON.parse(raw);
      const record = objectAt(value);
      assertExactKeys(record, ["schemaVersion", "revision", "settings"]);
      if (record.schemaVersion !== RUNTIME_SETTINGS_SCHEMA_VERSION) {
        throw new Error("unsupported schema version");
      }
      if (!Number.isSafeInteger(record.revision) || (record.revision as number) < 0) {
        throw new Error("invalid revision");
      }
      return {
        schemaVersion: RUNTIME_SETTINGS_SCHEMA_VERSION,
        revision: record.revision as number,
        settings: parseRuntimeSettingsOverrides(record.settings),
      };
    } catch (error) {
      throw new SettingsStoreError(
        "SETTINGS_INVALID",
        "Web 管理设置文件结构无效；请修复或移走 admin-settings.json 后重试。",
        { cause: safeParseCause(error) },
      );
    }
  }

  private async saveDocument(document: StoredAdminSettings): Promise<void> {
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await mkdir(this.dataDir, { recursive: true });
      await writeFile(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw new SettingsStoreError(
        "SETTINGS_WRITE_FAILED",
        "无法原子写入 Web 管理设置文件。",
        { cause: safeFileCause(error) },
      );
    }
  }

  private viewFor(
    document: StoredAdminSettings,
    secretOverrides: RuntimeSecretOverrides,
  ): RuntimeSettingsView {
    return createRuntimeSettingsView(
      document.revision,
      document.settings,
      secretOverrides,
      this.environment,
    );
  }
}

function validateExpectedRevision(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new SettingsStoreError(
      "SETTINGS_INVALID",
      "expectedRevision 必须是非负安全整数。",
    );
  }
}

function structurallyEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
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

function safeFileCause(error: unknown): Error {
  const code = isNodeError(error) && typeof error.code === "string" ? error.code : "UNKNOWN";
  return new Error(`file system error (${code})`);
}

function safeParseCause(error: unknown): Error {
  const name = error instanceof Error && error.name ? error.name : "UNKNOWN";
  return new Error(`settings document parse error (${name})`);
}

function safeSettingsCause(error: unknown): Error {
  if (error instanceof SettingsStoreError) return new Error(error.code);
  const name = error instanceof Error && error.name ? error.name : "UNKNOWN";
  return new Error(`settings operation error (${name})`);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
