import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

export interface StoredSpotifyToken {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
  tokenType: string;
}

export class SpotifyTokenStore {
  private readonly filePath: string;

  constructor(private readonly dataDir: string) {
    this.filePath = path.join(dataDir, "spotify-token.json");
  }

  async load(): Promise<StoredSpotifyToken | undefined> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const value: unknown = JSON.parse(raw);
      if (!isStoredToken(value)) {
        throw new Error("token 文件结构不正确");
      }
      return value;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return undefined;
      throw new Error(`无法读取 Spotify token：${String(error)}`, { cause: error });
    }
  }

  async save(token: StoredSpotifyToken): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(token, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporaryPath, this.filePath);
  }

  async clear(): Promise<void> {
    try {
      await unlink(this.filePath);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return;
      throw new Error(`无法清除 Spotify token：${String(error)}`, { cause: error });
    }
  }
}

function isStoredToken(value: unknown): value is StoredSpotifyToken {
  if (!value || typeof value !== "object") return false;
  const token = value as Record<string, unknown>;
  return (
    typeof token.accessToken === "string" &&
    typeof token.refreshToken === "string" &&
    typeof token.expiresAt === "number" &&
    typeof token.scope === "string" &&
    typeof token.tokenType === "string"
  );
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
