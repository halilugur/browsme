import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(extRoot, "..");
const distDir = path.join(extRoot, "dist");
const releaseDir = path.join(repoRoot, "release");

const manifestPath = path.join(distDir, "manifest.json");
if (!fs.existsSync(manifestPath)) {
  console.error(`[Browsme Package] Missing ${manifestPath}. Run 'npm run build' first.`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

const errors = [];
if (manifest.manifest_version !== 3) {
  errors.push(`manifest_version must be 3 (got ${String(manifest.manifest_version)})`);
}
if (!manifest.name || manifest.name.length > 45) {
  errors.push(`manifest.name must be 1..45 chars (got ${manifest.name?.length ?? 0})`);
}
// Resolve __MSG_x__ placeholders through the default locale before validating.
const localeMessages = (() => {
  const loc = manifest.default_locale;
  const file = loc ? path.join(distDir, "_locales", loc, "messages.json") : null;
  return file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
})();
for (const key of ["name", "description"]) {
  const m = /^__MSG_(\w+)__$/.exec(String(manifest[key] ?? ""));
  if (m) {
    const resolved = localeMessages[m[1]]?.message;
    if (!resolved) errors.push(`manifest.${key} references missing locale message '${m[1]}'`);
    else manifest[key] = resolved;
  }
}
for (const dir of fs.existsSync(path.join(distDir, "_locales")) ? fs.readdirSync(path.join(distDir, "_locales")) : []) {
  const msgs = JSON.parse(fs.readFileSync(path.join(distDir, "_locales", dir, "messages.json"), "utf8"));
  const desc = msgs.extDescription?.message ?? "";
  if (desc.length > 132) errors.push(`_locales/${dir} extDescription exceeds 132 chars (${desc.length})`);
}
if (!manifest.description || manifest.description.length > 132) {
  errors.push(
    `manifest.description must be 1..132 chars for Chrome Web Store (got ${manifest.description?.length ?? 0})`
  );
}
if (!manifest.version || !/^\d+(\.\d+){0,3}$/.test(manifest.version)) {
  errors.push(`manifest.version '${String(manifest.version)}' is not a valid Chrome version`);
}

for (const size of ["16", "48", "128"]) {
  const rel = manifest.icons?.[size];
  if (!rel || !fs.existsSync(path.join(distDir, rel))) {
    errors.push(`Missing ${size}px icon in dist (${rel ?? "unset"})`);
  }
}

const forbiddenFiles = [];
function walkAndNormalize(dir) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += walkAndNormalize(fullPath);
      continue;
    }
    if (entry.name === ".DS_Store" || entry.name.endsWith(".map")) {
      forbiddenFiles.push(path.relative(distDir, fullPath));
      continue;
    }
    fs.chmodSync(fullPath, 0o644);
    count += 1;
  }
  return count;
}

const fileCount = walkAndNormalize(distDir);
if (forbiddenFiles.length > 0) {
  errors.push(`Disallowed packaging files in dist/: ${forbiddenFiles.join(", ")}`);
}

if (errors.length > 0) {
  for (const err of errors) console.error(`[Browsme Package] Error: ${err}`);
  process.exit(1);
}

fs.mkdirSync(releaseDir, { recursive: true });
const outZipPath = path.join(releaseDir, `browsme-v${manifest.version}.zip`);
if (fs.existsSync(outZipPath)) {
  fs.unlinkSync(outZipPath);
}

execFileSync("zip", ["-r", "-q", outZipPath, "."], { cwd: distDir });

const stats = fs.statSync(outZipPath);
console.log(
  `[Browsme Package] OK — ${path.relative(repoRoot, outZipPath)} (${fileCount} files, ${stats.size} bytes)`
);
