import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const runtimeRoot = path.resolve(repoRoot, ".runtime");
const envPath = path.join(repoRoot, ".env");
const jsonOutput = process.argv.includes("--json");
const checks = [];

function check(name, ok, severity, detail) {
  checks.push({ name, ok: Boolean(ok), severity, detail });
}

function commandVersion(command, args = ["--version"]) {
  try {
    const isCommandShim = process.platform === "win32" && command.toLowerCase().endsWith(".cmd");
    const executable = isCommandShim ? process.env.ComSpec ?? "cmd.exe" : command;
    const commandArgs = isCommandShim
      ? ["/d", "/s", "/c", `${command} ${args.join(" ")}`]
      : args;
    return execFileSync(executable, commandArgs, {
      encoding: "utf8",
      windowsHide: true,
    }).trim().split(/\r?\n/)[0];
  } catch {
    return null;
  }
}

function parseEnvKeys() {
  if (!existsSync(envPath)) return new Map();
  const values = new Map();
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = /^\s*([^#=\s]+)\s*=\s*(.*)$/.exec(line);
    if (match) values.set(match[1], match[2].trim().length > 0);
  }
  return values;
}

function envValue(name) {
  if (!existsSync(envPath)) return undefined;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = /^\s*([^#=\s]+)\s*=\s*(.*)$/.exec(line);
    if (match?.[1] !== name) continue;
    return match[2].trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return undefined;
}

const nodeVersion = process.versions.node;
const [major, minor] = nodeVersion.split(".").map(Number);
check("node", major > 20 || (major === 20 && minor >= 19), "error", `Node ${nodeVersion}`);
for (const [name, command] of [["npm", "npm.cmd"], ["git", "git.exe"], ["tar", "tar.exe"]]) {
  const version = commandVersion(command);
  check(name, version !== null, "error", version ?? "not found");
}
check("package-lock", existsSync(path.join(repoRoot, "package-lock.json")), "error", "required for npm ci");
check(
  "env-file",
  existsSync(envPath),
  "warning",
  existsSync(envPath) ? "values are never printed" : "optional when credentials are saved in the local Web admin",
);
const configuredDataDir = path.resolve(
  repoRoot,
  process.env.DATA_DIR?.trim() || envValue("DATA_DIR") || "./data",
);
check(
  "data-directory",
  existsSync(configuredDataDir),
  "warning",
  existsSync(configuredDataDir) ? "shared runtime data directory" : "created on first start",
);
check("server-build", existsSync(path.join(repoRoot, "dist", "index.js")), "warning", "rebuilt inside every release");
check("web-build", existsSync(path.join(repoRoot, "web-dist", "index.html")), "warning", "rebuilt inside every release");

const envKeys = parseEnvKeys();
const webSettingsPath = path.join(configuredDataDir, "admin-settings.json");
const webSecretsPath = path.join(configuredDataDir, "admin-secrets.dpapi.json");
const hasWebSettings = existsSync(webSettingsPath);
const hasWebSecrets = existsSync(webSecretsPath);
check(
  "web-admin-store",
  hasWebSettings === hasWebSecrets,
  "error",
  hasWebSettings && hasWebSecrets
    ? "settings and DPAPI secret envelope are present"
    : hasWebSettings || hasWebSecrets
      ? "settings and DPAPI secret files are incomplete"
      : "not used yet",
);
const dingtalkEnvConfigured =
  envKeys.get("DINGTALK_CLIENT_ID") === true
  && envKeys.get("DINGTALK_CLIENT_SECRET") === true;
const feishuEnvConfigured =
  envKeys.get("FEISHU_APP_ID") === true
  && envKeys.get("FEISHU_APP_SECRET") === true;
const spotifyEnvConfigured =
  envKeys.get("SPOTIFY_CLIENT_ID") === true
  && envKeys.get("SPOTIFY_CLIENT_SECRET") === true;
const webCredentialsPossible = hasWebSettings && hasWebSecrets;
check(
  "chat-credentials",
  dingtalkEnvConfigured || feishuEnvConfigured || webCredentialsPossible,
  "error",
  dingtalkEnvConfigured
    ? "DingTalk credentials in environment"
    : feishuEnvConfigured
      ? "Feishu credentials in environment"
      : webCredentialsPossible
        ? "stored Web configuration present; values are not printed"
        : "configure DingTalk or Feishu in .env or /settings",
);
check(
  "spotify-credentials",
  spotifyEnvConfigured || webCredentialsPossible,
  "error",
  spotifyEnvConfigured
    ? "Spotify credentials in environment"
    : webCredentialsPossible
      ? "stored Web configuration present; values are not printed"
      : "configure Spotify in .env or /settings",
);
const configuredHost = (() => {
  if (!existsSync(envPath)) return "127.0.0.1";
  const match = /^\s*SERVER_HOST\s*=\s*(.*)$/m.exec(readFileSync(envPath, "utf8"));
  return match ? match[1].trim().replace(/^['"]|['"]$/g, "") : "127.0.0.1";
})();
check("loopback-host", ["127.0.0.1", "localhost", "::1", ""].includes(configuredHost), "error", configuredHost || "127.0.0.1");

const statePath = path.join(runtimeRoot, "current.json");
if (existsSync(statePath)) {
  try {
    const state = JSON.parse(readFileSync(statePath, "utf8").replace(/^\uFEFF/, ""));
    const release = path.resolve(String(state.releasePath ?? ""));
    const releasesRoot = path.resolve(runtimeRoot, "releases") + path.sep;
    const validPath = release === repoRoot || release.toLowerCase().startsWith(releasesRoot.toLowerCase());
    check("runtime-state", state.schemaVersion === 1 && validPath && Number.isInteger(state.pid), "error", "schema/path/PID validation");
    try {
      process.kill(state.pid, 0);
      check("managed-pid", true, "warning", `PID ${state.pid} exists; command and port are verified by status.ps1`);
    } catch {
      check("managed-pid", false, "warning", "recorded PID is not running");
    }
  } catch {
    check("runtime-state", false, "error", "invalid JSON or unsafe release path");
  }
} else {
  check("runtime-state", true, "warning", "not deployed yet");
}

const legacyLogs = readdirSync(repoRoot, { withFileTypes: true })
  .filter((entry) => entry.isFile() && (
    entry.name === "runtime.out.log"
    || entry.name === "runtime.err.log"
    || /^runtime\..+\.previous\.log$/i.test(entry.name)
    || /^runtime\..+\.failed-start\.log$/i.test(entry.name)
  ));
check("legacy-logs", legacyLogs.length === 0, "warning", legacyLogs.length ? `${legacyLogs.length} root logs await quarantine` : "none");

const failed = checks.filter((item) => !item.ok && item.severity === "error");
const warnings = checks.filter((item) => !item.ok && item.severity === "warning");
const result = {
  ok: failed.length === 0,
  repoRoot,
  runtimeRoot,
  errors: failed.length,
  warnings: warnings.length,
  checks,
};

if (jsonOutput) console.log(JSON.stringify(result, null, 2));
else {
  for (const item of checks) console.log(`${item.ok ? "PASS" : item.severity === "error" ? "FAIL" : "WARN"} ${item.name}: ${item.detail}`);
  console.log(`Doctor result: ${result.ok ? "ready" : "not ready"}; ${result.errors} errors, ${result.warnings} warnings.`);
}
if (!result.ok) process.exitCode = 1;
