import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const dryRun = process.argv.includes("--dry-run");
const allowedNames = new Set(["dist", "web-dist"]);

function assertBuildTarget(target) {
  const absolute = path.resolve(target);
  if (path.dirname(absolute) !== repoRoot || !allowedNames.has(path.basename(absolute))) {
    throw new Error(`Refusing unsafe clean target: ${absolute}`);
  }
  return absolute;
}

const targets = [...allowedNames].map((name) => assertBuildTarget(path.join(repoRoot, name)));
if (dryRun) {
  console.log(JSON.stringify({ action: "clean", targets, willMutate: false }, null, 2));
} else {
  for (const target of targets) await rm(target, { recursive: true, force: true });
  console.log(JSON.stringify({ cleaned: targets, runtimeUntouched: true }, null, 2));
}
