import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TRANSLATED_KEYS, setUiLanguage, t } from "../src/ui/i18n.js";

const root = path.resolve(__dirname, "..");

describe("UI localisation", () => {
  afterEach(() => setUiLanguage(undefined));

  it("translates to Turkish and interpolates variables", () => {
    setUiLanguage("tr");
    expect(t("Take over")).toBe("Kontrolü al");
    expect(t("Execution Log ({n})", { n: 3 })).toBe("Çalıştırma Kaydı (3)");
    expect(t("Not in dictionary")).toBe("Not in dictionary");
    setUiLanguage("en");
    expect(t("Execution Log ({n})", { n: 3 })).toBe("Execution Log (3)");
  });

  it("has a Turkish translation for every literal wrapped in the UI", () => {
    const keys = new Set(TRANSLATED_KEYS);
    const files = [
      "src/sidepanel/main.ts",
      "src/options/main.ts",
      "src/content/visual-indicator.ts",
      "src/content/workflow-recorder.ts",
      "src/background/permissions.ts",
      "src/ui/nativeSetup.ts"
    ];
    const missing: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(path.join(root, f), "utf8");
      for (const m of src.matchAll(/\b(?:tl|t)\("((?:[^"\\]|\\.)*)"/g)) {
        const key = JSON.parse(`"${m[1]}"`) as string;
        if (!keys.has(key)) missing.push(`${f}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("covers every banner/cursor action label", async () => {
    const { describeToolAction } = await import("../src/background/tools/labels.js");
    const keys = new Set(TRANSLATED_KEYS);
    const actions = ["left_click", "right_click", "double_click", "left_click_drag", "scroll", "type", "key", "screenshot"];
    for (const a of actions) expect(keys.has(describeToolAction("computer", { action: a }))).toBe(true);
    for (const tool of ["navigate", "read_page", "form_input", "javascript_tool", "file_upload", "wait_for"]) {
      expect(keys.has(describeToolAction(tool, {}))).toBe(true);
    }
  });

  it("ships matching manifest locale messages for en and tr", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "public/manifest.json"), "utf8"));
    const used = JSON.stringify(manifest).match(/__MSG_(\w+)__/g)!.map((s) => s.slice(6, -2));
    for (const lang of ["en", "tr"]) {
      const msgs = JSON.parse(fs.readFileSync(path.join(root, `public/_locales/${lang}/messages.json`), "utf8"));
      for (const k of used) expect(msgs[k]?.message, `${lang}:${k}`).toBeTruthy();
      expect(msgs.extDescription.message.length).toBeLessThanOrEqual(132);
    }
  });
});
