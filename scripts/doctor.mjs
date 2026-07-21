import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const runtimeRoot = path.resolve(repoRoot, ".runtime");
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
  const envPath = path.join(repoRoot, ".env");
  if (!existsSync(envPath)) return new Map();
  const values = new Map();
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = /^\s*([^#=\s]+)\s*=\s*(.*)$/.exec(line);
    if (match) values.set(match[1], match[2].trim().length > 0);
  }
  return values;
}

const nodeVersion = process.versions.node;
const [major, minor] = nodeVersion.split(".").map(Number);
check("node", major > 20 || (major === 20 && minor >= 19), "error", `Node ${nodeVersion}`);
for (const [name, command] of [["npm", "npm.cmd"], ["git", "git.exe"], ["tar", "tar.exe"]]) {
  const version = commandVersion(command);
  check(name, version !== null, "error", version ?? "not found");
}
check("package-lock", existsSync(path.join(repoRoot, "package-lock.json")), "error", "required for npm ci");
check("env-file", existsSync(path.join(repoRoot, ".env")), "error", "values are never printed");
check("data-directory", existsSync(path.join(repoRoot, "data")), "error", "shared root data directory");
check("server-build", existsSync(path.join(repoRoot, "dist", "index.js")), "warning", "rebuilt inside every release");
check("web-build", existsSync(path.join(repoRoot, "web-dist", "index.html")), "warning", "rebuilt inside every release");

const envKeys = parseEnvKeys();
for (const name of ["DINGTALK_CLIENT_ID", "DINGTALK_CLIENT_SECRET", "SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"]) {
  check(`env:${name}`, envKeys.get(name) === true, "error", envKeys.has(name) ? "present" : "missing");
}
const configuredHost = (() => {
  const envPath = path.join(repoRoot, ".env");
  if (!existsSync(envPath)) return "127.0.0.1";
  const match = /^\s*SERVER_HOST\s*=\s*(.*)$/m.exec(readFileSync(envPath, "utf8"));
  return match ? match[1].trim().replace(/^['"]|['"]$/g, "") : "127.0.0.1";
})();
check("loopback-host", ["127.0.0.1", "localhost", "::1", ""].includes(configuredHost), "error", configuredHost || "127.0.0.1");

const statePath = path.join(runtimeRoot, "current.json");
if (existsSync(statePath)) {
  try {
    const state = JSON.parse(readFileSync(statePath, "utf8"));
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
