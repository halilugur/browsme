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
  try {
    const res = await fetch("http://127.0.0.1:9229/api/status", {
      signal: AbortSignal.timeout(800)
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { extensionId?: string | null };
    return data.extensionId || null;
  } catch {
    return null;
  }
}

function getChromeNativeHostsDir(): string {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(
      home,
      "Library",
      "Application Support",
      "Google",
      "Chrome",
      "NativeMessagingHosts"
    );
  }
  if (process.platform === "linux") {
    return path.join(home, ".config", "google-chrome", "NativeMessagingHosts");
  }
  throw new Error(`Unsupported platform for automatic install: ${process.platform}`);
}

async function main() {
  const extDist = path.join(repoRoot, "extension", "dist");
  const realExtDist = fs.existsSync(extDist) ? fs.realpathSync(extDist) : extDist;

  const idSet = new Set<string>();
  for (const id of parseCliExtensionIds(process.argv.slice(2))) {
    idSet.add(id);
  }
  const liveId = await fetchLiveBridgeExtensionId();
  if (liveId) idSet.add(liveId);
  idSet.add(computeUnpackedExtensionId(extDist));
  idSet.add(computeUnpackedExtensionId(realExtDist));

  const wrapperDir = path.join(bridgeRoot, "bin");
  const wrapperPath = path.join(wrapperDir, "browsme-native-host");
  const hostScriptPath = path.join(bridgeRoot, "dist", "nativeHost.js");

  fs.mkdirSync(wrapperDir, { recursive: true });
  const wrapperContent = [
    "#!/bin/sh",
    `exec "${process.execPath}" "${hostScriptPath}" "$@"`,
    ""
  ].join("\n");
  fs.writeFileSync(wrapperPath, wrapperContent, { mode: 0o755 });
  fs.chmodSync(wrapperPath, 0o755);

  const manifestDir = getChromeNativeHostsDir();
  fs.mkdirSync(manifestDir, { recursive: true });
  const manifestPath = path.join(manifestDir, "com.browsme.host.json");

  const manifest = {
    name: "com.browsme.host",
    description: "Browsme Chrome Native Messaging Host",
    path: wrapperPath,
    type: "stdio",
    allowed_origins: Array.from(idSet).map((id) => `chrome-extension://${id}/`)
  };

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.log(
    `[Browsme Native Host] Installed ${manifestPath} -> ${wrapperPath} (allowed_origins: ${manifest.allowed_origins.join(", ")})`
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error("[Browsme Native Host] Install failed:", err);
    process.exit(1);
  });
}
