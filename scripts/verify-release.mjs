import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const releasePath = path.resolve(argument("--release") ?? process.cwd());
const repoRoot = path.resolve(argument("--repo-root") ?? path.join(releasePath, "..", "..", ".."));
const allowLegacyFallback = process.argv.includes("--allow-legacy-fallback");
const releasesRoot = path.resolve(repoRoot, ".runtime", "releases") + path.sep;
if (!releasePath.toLowerCase().startsWith(releasesRoot.toLowerCase())) {
  throw new Error("Release must be an absolute child of this repository's .runtime/releases directory.");
}

const required = [
  "package.json",
  "package-lock.json",
  path.join("dist", "index.js"),
  path.join("web-dist", "index.html"),
  "node_modules",
];
if (!allowLegacyFallback) required.push(path.join("scripts", "start.ps1"));
const missing = required.filter((name) => !existsSync(path.join(releasePath, name)));
if (missing.length) throw new Error(`Release is missing required artifacts: ${missing.join(", ")}`);

const forbidden = [".env", "data", ".runtime"].filter((name) => existsSync(path.join(releasePath, name)));
if (forbidden.length) throw new Error(`Release contains forbidden mutable/private paths: ${forbidden.join(", ")}`);

const manifest = JSON.parse(readFileSync(path.join(releasePath, "package.json"), "utf8"));
if (manifest.dependencies?.["dingtalk-stream"] !== "2.1.6-beta.1") {
  throw new Error("dingtalk-stream must remain exactly pinned to 2.1.6-beta.1.");
}

console.log(JSON.stringify({
  verified: true,
  releasePath,
  legacyFallback: allowLegacyFallback,
  requiredArtifacts: required.length,
  forbiddenArtifacts: 0,
}, null, 2));
