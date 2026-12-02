import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bridgeRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(bridgeRoot, "..");

export function computeUnpackedExtensionId(absPath: string): string {
  const normalized = path.resolve(absPath);
  const digest = createHash("sha256").update(normalized, "utf8").digest("hex");
  let id = "";
  for (let i = 0; i < 32; i++) {
    const nibble = parseInt(digest[i]!, 16);
    id += String.fromCharCode(97 + nibble);
  }
  return id;
}

const EXTENSION_ID_RE = /^[a-p]{32}$/;

/** Browsme as published on the Chrome Web Store; always allowed by the host. */
export const OFFICIAL_STORE_EXTENSION_IDS = ["cbjbmjpmlcicmiinpgjfdhopmdpkbkjj"];

/**
 * Union of the origins already allowed by an existing host manifest and the new
 * IDs, so registering the Web Store build never drops the unpacked dev build
 * (or vice versa). Invalid IDs are rejected.
 */
export function mergeAllowedOrigins(existingManifestJson: string | null, ids: Iterable<string>): string[] {
  const out = new Set<string>();
  if (existingManifestJson) {
    try {
      const prev = JSON.parse(existingManifestJson) as { allowed_origins?: unknown };
      for (const o of Array.isArray(prev.allowed_origins) ? prev.allowed_origins : []) {
        if (typeof o === "string" && /^chrome-extension:\/\/[a-p]{32}\/$/.test(o)) out.add(o);
      }
    } catch {
      // Corrupt manifest: rebuild from the new IDs
    }
  }
  for (const id of ids) {
    if (!EXTENSION_ID_RE.test(id)) throw new Error(`Invalid Chrome extension ID '${id}' (expected 32 letters a-p).`);
    out.add(`chrome-extension://${id}/`);
  }
  return Array.from(out);
}

function parseCliExtensionIds(argv: string[]): string[] {
  const ids: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--extension-id" && argv[i + 1]) {
      ids.push(argv[++i]!.trim());
    } else if (arg.startsWith("--extension-id=")) {
      ids.push(arg.slice("--extension-id=".length).trim());
    }
  }
  return ids.filter(Boolean);
}

async function fetchLiveBridgeExtensionId(): Promise<string | null> {
  const port = Number(process.env.BROWSME_PORT || 9229);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`, {
      signal: AbortSignal.timeout(800)
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { extensionId?: string | null };
    return data.extensionId || null;
  } catch {
    return null;
  }
}

export const NATIVE_HOST_NAME = "com.browsme.host";

export interface NativeHostTarget {
  browser: string;
  /** macOS/Linux: directory that receives com.browsme.host.json. */
  manifestDir?: string;
  /** Windows: HKCU registry key whose default value points at the manifest. */
  registryKey?: string;
  /** Install even if the browser does not look installed (Google Chrome). */
  always: boolean;
}

const UNIX_BROWSERS: Array<{ browser: string; mac: string[]; linux: string[]; always?: boolean }> = [
  { browser: "Google Chrome", mac: ["Google", "Chrome"], linux: ["google-chrome"], always: true },
  { browser: "Google Chrome Beta", mac: ["Google", "Chrome Beta"], linux: ["google-chrome-beta"] },
  { browser: "Google Chrome Dev", mac: ["Google", "Chrome Dev"], linux: ["google-chrome-unstable"] },
  { browser: "Google Chrome Canary", mac: ["Google", "Chrome Canary"], linux: [] },
  { browser: "Chromium", mac: ["Chromium"], linux: ["chromium"] },
  { browser: "Brave", mac: ["BraveSoftware", "Brave-Browser"], linux: ["BraveSoftware", "Brave-Browser"] },
  { browser: "Microsoft Edge", mac: ["Microsoft Edge"], linux: ["microsoft-edge"] },
  { browser: "Vivaldi", mac: ["Vivaldi"], linux: ["vivaldi"] }
];

const WINDOWS_BROWSERS: Array<{ browser: string; key: string; always?: boolean }> = [
  { browser: "Google Chrome", key: "Software\\Google\\Chrome", always: true },
  { browser: "Chromium", key: "Software\\Chromium" },
  { browser: "Microsoft Edge", key: "Software\\Microsoft\\Edge" },
  { browser: "Brave", key: "Software\\BraveSoftware\\Brave-Browser" },
  { browser: "Vivaldi", key: "Software\\Vivaldi" }
];

export function getNativeHostTargets(platform: NodeJS.Platform, home: string): NativeHostTarget[] {
  if (platform === "darwin" || platform === "linux") {
    const base =
      platform === "darwin"
        ? path.join(home, "Library", "Application Support")
        : path.join(home, ".config");
    return UNIX_BROWSERS.filter((b) => (platform === "darwin" ? b.mac : b.linux).length > 0).map((b) => ({
      browser: b.browser,
      manifestDir: path.join(base, ...(platform === "darwin" ? b.mac : b.linux), "NativeMessagingHosts"),
      always: Boolean(b.always)
    }));
  }
  if (platform === "win32") {
    return WINDOWS_BROWSERS.map((b) => ({
      browser: b.browser,
      registryKey: `HKCU\\${b.key}\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
      always: Boolean(b.always)
    }));
  }
  throw new Error(`Unsupported platform for automatic install: ${platform}`);
}

function writeWrapper(): string {
  const wrapperDir = path.join(bridgeRoot, "bin");
  const hostScriptPath = path.join(bridgeRoot, "dist", "nativeHost.js");
  fs.mkdirSync(wrapperDir, { recursive: true });
  if (process.platform === "win32") {
    const wrapperPath = path.join(wrapperDir, "browsme-native-host.cmd");
    fs.writeFileSync(wrapperPath, `@echo off\r\n"${process.execPath}" "${hostScriptPath}" %*\r\n`);
    return wrapperPath;
  }
  const wrapperPath = path.join(wrapperDir, "browsme-native-host");
  const q = (v: string) => `'${v.replace(/'/g, "'\\''")}'`;
  fs.writeFileSync(wrapperPath, ["#!/bin/sh", `exec ${q(process.execPath)} ${q(hostScriptPath)} "$@"`, ""].join("\n"), {
    mode: 0o755
  });
  fs.chmodSync(wrapperPath, 0o755);
  return wrapperPath;
}

async function main() {
  const extDist = path.join(repoRoot, "extension", "dist");
  const realExtDist = fs.existsSync(extDist) ? fs.realpathSync(extDist) : extDist;

  const idSet = new Set<string>(OFFICIAL_STORE_EXTENSION_IDS);
  for (const id of parseCliExtensionIds(process.argv.slice(2))) {
    idSet.add(id);
  }
  const liveId = await fetchLiveBridgeExtensionId();
  if (liveId) idSet.add(liveId);
  idSet.add(computeUnpackedExtensionId(extDist));
  idSet.add(computeUnpackedExtensionId(realExtDist));

  const wrapperPath = writeWrapper();
  const buildManifest = (existingPath: string | null) => {
    const existing = existingPath && fs.existsSync(existingPath) ? fs.readFileSync(existingPath, "utf8") : null;
    return {
      name: NATIVE_HOST_NAME,
      description: "Browsme Chrome Native Messaging Host",
      path: wrapperPath,
      type: "stdio",
      allowed_origins: mergeAllowedOrigins(existing, idSet)
    };
  };
  let manifest = buildManifest(null);
  const installed: string[] = [];

  if (process.platform === "win32") {
    const manifestDir = path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
      "Browsme",
      "NativeMessagingHosts"
    );
    fs.mkdirSync(manifestDir, { recursive: true });
    const manifestPath = path.join(manifestDir, `${NATIVE_HOST_NAME}.json`);
    manifest = buildManifest(manifestPath);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
    for (const target of getNativeHostTargets("win32", os.homedir())) {
      try {
        execFileSync("reg", ["add", target.registryKey!, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"], {
          stdio: "ignore"
        });
        installed.push(`${target.browser} (${target.registryKey})`);
      } catch (err) {
        if (target.always) throw err;
      }
    }
  } else {
    for (const target of getNativeHostTargets(process.platform, os.homedir())) {
      const browserProfileDir = path.dirname(target.manifestDir!);
      if (!target.always && !fs.existsSync(browserProfileDir)) continue;
      fs.mkdirSync(target.manifestDir!, { recursive: true });
      const manifestPath = path.join(target.manifestDir!, `${NATIVE_HOST_NAME}.json`);
      manifest = buildManifest(manifestPath);
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
      installed.push(`${target.browser} (${manifestPath})`);
    }
  }

  console.log(
    `[Browsme Native Host] Installed for:\n  - ${installed.join("\n  - ")}\n  -> ${wrapperPath}\n  allowed_origins: ${manifest.allowed_origins.join(", ")}`
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error("[Browsme Native Host] Install failed:", err);
    process.exit(1);
  });
}
