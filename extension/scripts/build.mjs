import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(extRoot, "..");
const distDir = path.join(extRoot, "dist");
const publicDir = path.join(extRoot, "public");

const sharedAlias = {
  "@browsme/shared": path.join(repoRoot, "shared", "src", "index.ts")
};

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

// 1. Build HTML UI pages (Side Panel + Options) and copy public/* into dist/
await build({
  root: extRoot,
  publicDir,
  resolve: { alias: sharedAlias },
  build: {
    outDir: distDir,
    emptyOutDir: false,
    minify: "esbuild",
    rollupOptions: {
      input: {
        sidepanel: path.join(extRoot, "sidepanel.html"),
        options: path.join(extRoot, "options.html")
      }
    }
  }
});

// 2. Build MV3 ES Module Service Worker as a single self-contained file
await build({
  root: extRoot,
  publicDir: false,
  resolve: { alias: sharedAlias },
  build: {
    outDir: distDir,
    emptyOutDir: false,
    minify: "esbuild",
    lib: {
      entry: path.join(extRoot, "src", "background", "index.ts"),
      formats: ["es"],
      fileName: () => "service-worker.js"
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true
      }
    }
  }
});

// 3. Build classic IIFE scripts (content scripts, offscreen worker, gif viewer)
const iifeEntries = [
  {
    name: "BrowsmeA11yTree",
    entry: path.join(extRoot, "src", "content", "accessibility-tree.ts"),
    outDir: path.join(distDir, "content"),
    fileName: "accessibility-tree.js"
  },
  {
    name: "BrowsmeCursorMotionBundle",
    entry: path.join(extRoot, "src", "content", "cursor-motion.ts"),
    outDir: path.join(distDir, "content"),
    fileName: "cursor-motion.js"
  },
  {
    name: "BrowsmeVisualIndicator",
    entry: path.join(extRoot, "src", "content", "visual-indicator.ts"),
    outDir: path.join(distDir, "content"),
    fileName: "visual-indicator.js"
  },
  {
    name: "BrowsmeWorkflowRecorder",
    entry: path.join(extRoot, "src", "content", "workflow-recorder.ts"),
    outDir: path.join(distDir, "content"),
    fileName: "workflow-recorder.js"
  },
  {
    name: "BrowsmeOffscreen",
    entry: path.join(extRoot, "src", "offscreen", "offscreen.ts"),
    outDir: distDir,
    fileName: "offscreen.js"
  },
  {
    name: "BrowsmeGifViewer",
    entry: path.join(extRoot, "src", "gif_viewer", "gif_viewer.ts"),
    outDir: distDir,
    fileName: "gif_viewer.js"
  }
];

for (const item of iifeEntries) {
  await build({
    root: extRoot,
    publicDir: false,
    resolve: { alias: sharedAlias },
    build: {
      outDir: item.outDir,
      emptyOutDir: false,
      minify: "esbuild",
      lib: {
        entry: item.entry,
        name: item.name,
        formats: ["iife"],
        fileName: () => item.fileName
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true
        }
      }
    }
  });
}

// 4. Verify manifest integrity inside dist/
const manifestPath = path.join(distDir, "manifest.json");
if (!fs.existsSync(manifestPath)) {
  throw new Error("dist/manifest.json is missing!");
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

const requiredFiles = [
  manifest.background?.service_worker,
  manifest.side_panel?.default_path,
  manifest.options_page,
  "offscreen.html",
  "offscreen.js",
  "gif.js",
  "gif.worker.js",
  "gif_viewer.js",
  ...Object.values(manifest.icons || {}),
  ...(manifest.content_scripts || []).flatMap((cs) => cs.js || []),
  ...(manifest.web_accessible_resources || []).flatMap((w) => w.resources || [])
].filter(Boolean);

const missing = requiredFiles.filter((rel) => !fs.existsSync(path.join(distDir, rel)));
if (missing.length > 0) {
  throw new Error(`Manifest integrity check failed. Missing files: ${missing.join(", ")}`);
}

// Verify content scripts contain no ES module import/export syntax
for (const cs of manifest.content_scripts || []) {
  for (const rel of cs.js || []) {
    const code = fs.readFileSync(path.join(distDir, rel), "utf8");
    if (/\b(?:import|export)\s*(?:\{|from\b|\*)/.test(code)) {
      throw new Error(`Content script ${rel} contains ES module import/export syntax!`);
    }
  }
}

console.log(
  `[Browsme Build] OK — verified ${requiredFiles.length} manifest/runtime files in ${distDir}`
);
