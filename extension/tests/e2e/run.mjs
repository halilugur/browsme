#!/usr/bin/env node
// Real-Chrome end-to-end test for the built extension (extension/dist).
//
// Launches Chrome with a throwaway profile over --remote-debugging-pipe, loads
// the unpacked extension via CDP Extensions.loadUnpacked (requires
// --enable-unsafe-extension-debugging, Chrome 126+), opens the extension's own
// options page and drives tools exactly like the Side Panel does
// (chrome.runtime.sendMessage EXECUTE_TOOL), against local fixture pages.
//
//   npm run build && npm run test:e2e
//   CHROME_PATH=/path/to/chrome HEADFUL=1 npm run test:e2e
//
// No third-party dependencies.

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { framePage, mainPage, popupPage } from "./fixtures.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..", "..");
const distDir = path.join(repoRoot, "extension", "dist");

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
          "/Applications/Chromium.app/Contents/MacOS/Chromium"
        ]
      : process.platform === "win32"
        ? [
            `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
            `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return candidates.find((c) => c && fs.existsSync(c));
}

// ---------- fixture servers ----------
function serve(host, routes) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://x");
      const route = routes[url.pathname];
      if (!route) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      const [type, body, extraHeaders] = route();
      res.writeHead(200, { "Content-Type": type, ...(extraHeaders || {}) });
      res.end(body);
    });
    server.listen(0, host, () => resolve({ server, origin: `http://${host}:${server.address().port}` }));
  });
}

// ---------- CDP over pipe ----------
class PipeCdp {
  constructor(proc) {
    this.out = proc.stdio[3];
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    let buf = "";
    proc.stdio[4].on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let idx;
      while ((idx = buf.indexOf("\0")) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        const msg = JSON.parse(raw);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(`${msg.error.message} ${msg.error.data ?? ""}`));
          else resolve(msg.result);
        } else if (msg.method) {
          for (const l of this.listeners) l(msg);
        }
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const msg = { id, method, params, ...(sessionId ? { sessionId } : {}) };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.out.write(JSON.stringify(msg) + "\0");
    });
  }
}

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${detail && !ok ? `\n        ${detail}` : ""}`);
}

async function main() {
  if (!fs.existsSync(path.join(distDir, "manifest.json"))) {
    console.error("extension/dist missing — run `npm run build` first.");
    process.exit(2);
  }
  const chromePath = findChrome();
  if (!chromePath) {
    console.error("Chrome not found. Set CHROME_PATH.");
    process.exit(2);
  }

  const frameSrv = await serve("localhost", { "/frame.html": () => ["text/html", framePage] });
  const tmpFile = path.join(os.tmpdir(), `browsme-e2e-${process.pid}.txt`);
  fs.writeFileSync(tmpFile, "hello from e2e");
  const mainSrv = await serve("127.0.0.1", {
    "/": () => ["text/html", mainPage(frameSrv.origin)],
    "/popup.html": () => ["text/html", popupPage],
    "/leave.html": () => [
      "text/html",
      '<!doctype html><title>leave</title><button id="b" style="width:300px;height:200px">x</button>' +
        "<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>"
    ],
    "/download.txt": () => ["text/plain", "download-body", { "Content-Disposition": 'attachment; filename="e2e.txt"' }]
  });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "browsme-e2e-profile-"));

  // Real Native Messaging chain: Chrome reads host manifests from
  // <user-data-dir>/NativeMessagingHosts, so this throwaway profile gets its own
  // com.browsme.host pointing at bridge/dist/nativeHost.js on a free port. It
  // starts with a *foreign* allowed origin to reproduce "Access ... is forbidden".
  const { computeUnpackedExtensionId } = await import(path.join(repoRoot, "bridge", "dist", "installNativeHost.js"));
  const expectedExtId = computeUnpackedExtensionId(fs.realpathSync(distDir));
  const bridgePort = await new Promise((resolve) => {
    const probe = http.createServer().listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
  const hostDir = path.join(profile, "NativeMessagingHosts");
  fs.mkdirSync(hostDir, { recursive: true });
  const hostWrapper = path.join(profile, "browsme-native-host");
  fs.writeFileSync(
    hostWrapper,
    `#!/bin/sh\nBROWSME_PORT=${bridgePort} exec '${process.execPath}' '${path.join(repoRoot, "bridge", "dist", "nativeHost.js")}' "$@"\n`,
    { mode: 0o755 }
  );
  const writeHostManifest = (ids) =>
    fs.writeFileSync(
      path.join(hostDir, "com.browsme.host.json"),
      JSON.stringify({
        name: "com.browsme.host",
        description: "Browsme E2E host",
        path: hostWrapper,
        type: "stdio",
        allowed_origins: ids.map((id) => `chrome-extension://${id}/`)
      })
    );
  writeHostManifest(["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
  const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "browsme-e2e-dl-"));
  const args = [
    `--user-data-dir=${profile}`,
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate,DownloadBubble",
    "--force-device-scale-factor=2",
    "--window-size=1280,900",
    ...(process.env.HEADFUL ? [] : ["--headless=new"]),
    // CI runners (Ubuntu 24.04 AppArmor) block Chrome's user-namespace sandbox.
    ...(process.env.CI ? ["--no-sandbox", "--disable-dev-shm-usage"] : []),
    "about:blank"
  ];
  console.log(`Chrome: ${chromePath}`);
  const proc = spawn(chromePath, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d.toString()));
  const cdp = new PipeCdp(proc);

  const cleanup = () => {
    try {
      proc.kill("SIGKILL");
    } catch {}
    mainSrv.server.close();
    frameSrv.server.close();
    for (const p of [profile, downloadDir, tmpFile]) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  };

  try {
    const version = await cdp.send("Browser.getVersion");
    console.log(`Browser: ${version.product}`);
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });

    // A tab opened BEFORE the extension exists has no content scripts: the
    // indicator must be injected on demand.
    const preTab = await cdp.send("Target.createTarget", { url: `${mainSrv.origin}/?pre=1` });
    await new Promise((r) => setTimeout(r, 800));

    const { id: extId } = await cdp.send("Extensions.loadUnpacked", { path: distDir });
    console.log(`Extension loaded: ${extId}`);
    await new Promise((r) => setTimeout(r, 1500));

    const { targetId } = await cdp.send("Target.createTarget", { url: `chrome-extension://${extId}/options.html` });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await new Promise((r) => setTimeout(r, 800));

    const evalExt = async (expression) => {
      const res = await cdp.send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        sessionId
      );
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return res.result.value;
    };
    const tool = (name, toolArgs = {}, session) =>
      evalExt(
        `chrome.runtime.sendMessage({ type: "EXECUTE_TOOL", tool: ${JSON.stringify(name)}, args: ${JSON.stringify(toolArgs)}, source: "native"${session ? `, session: ${JSON.stringify(session)}` : ""} })`
      );
    const js = async (tabId, code, frameId) => {
      const r = await tool("javascript_tool", { tabId, text: code, ...(frameId ? { frameId } : {}) });
      if (!r.success) throw new Error(`javascript_tool failed: ${r.error}`);
      return r.data?.value;
    };
    const rectCenter = async (tabId, sel) =>
      js(tabId, `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);

    console.log("\nRunning checks:");

    // --- Native Messaging: forbidden -> setup guidance -> connected -> HTTP + MCP ---
    check("unpacked extension ID matches the installer's computation", extId === expectedExtId, `${extId} vs ${expectedExtId}`);
    await evalExt(`chrome.runtime.sendMessage({ type: "NATIVE_PING" })`);
    await new Promise((r) => setTimeout(r, 600));
    const forbiddenState = await evalExt(`chrome.runtime.sendMessage({ type: "GET_STATE" })`);
    check(
      "host without this extension's ID reports 'forbidden'",
      /forbidden/i.test(forbiddenState.bridgeStatus.native.lastError ?? ""),
      JSON.stringify(forbiddenState.bridgeStatus.native)
    );
    await evalExt("location.reload(), true").catch(() => {});
    await new Promise((r) => setTimeout(r, 1200));
    const pageText = await evalExt("document.body.innerText");
    check(
      "Options shows the ID-specific registration command",
      pageText.includes(`node bridge/dist/installNativeHost.js --extension-id ${extId}`),
      pageText.slice(pageText.indexOf("Native Messaging"), pageText.indexOf("Native Messaging") + 400)
    );

    writeHostManifest([extId]); // what `installNativeHost.js --extension-id <id>` does
    const ping = await evalExt(`chrome.runtime.sendMessage({ type: "NATIVE_PING" })`);
    const nativeState = (await evalExt(`chrome.runtime.sendMessage({ type: "GET_STATE" })`)).bridgeStatus.native;
    check("after registering the ID the native host connects", ping?.ok === true && nativeState.state === "connected", JSON.stringify(nativeState));
    const bridgeBase = `http://127.0.0.1:${bridgePort}`;
    let httpStatus = null;
    for (let i = 0; i < 20 && !httpStatus?.connected; i++) {
      httpStatus = await fetch(`${bridgeBase}/api/status`).then((r) => r.json()).catch(() => null);
      if (!httpStatus?.connected) await new Promise((r) => setTimeout(r, 250));
    }
    check(
      "native host serves the HTTP bridge for this extension",
      httpStatus?.connected === true && httpStatus?.extensionId === extId && httpStatus?.transport === "native",
      JSON.stringify(httpStatus)
    );
    const mcp = async (body, sid) => {
      const r = await fetch(`${bridgeBase}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(sid ? { "Mcp-Session-Id": sid } : {}) },
        body: JSON.stringify(body)
      });
      return { sid: r.headers.get("mcp-session-id"), json: r.status === 202 ? null : await r.json() };
    };
    const init = await mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "e2e-client" } } });
    const mcpCtx = await mcp(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "tabs_context", arguments: { createIfEmpty: true } } },
      init.sid
    );
    const mcpNav = await mcp(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "navigate", arguments: { url: `${mainSrv.origin}/?via=mcp` } } },
      init.sid
    );
    const mcpGroups = await evalExt("chrome.tabGroups.query({}).then((gs) => gs.map((g) => g.title))");
    check(
      "MCP over the native bridge drives a tab in a group named after the client",
      mcpCtx.json?.result?.isError === false &&
        mcpNav.json?.result?.isError === false &&
        mcpGroups.some((t) => /E2e Client · [0-9a-f]{4}$/.test(t)),
      `${JSON.stringify(mcpNav.json?.result?.content?.[0])} groups=${JSON.stringify(mcpGroups)}`
    );

    // --- tabs & navigation ---
    const created = await tool("tabs_create", { url: `${mainSrv.origin}/` });
    check("tabs_create opens fixture tab", created.success, created.error);
    const tabId = created.data.id;
    const ready = await tool("wait_for", { tabId, selector: "#go", timeoutMs: 10000 });
    check("wait_for selector", ready.success, ready.error);
    const nav = await tool("navigate", { tabId, url: `${mainSrv.origin}/?step=nav` });
    const navTitle = await js(tabId, "document.readyState + '|' + location.search");
    check("navigate waits for the new document", nav.success && navTitle === "complete|?step=nav", `${nav.error ?? ""} ${navTitle}`);

    // --- indicators ---
    await tool("computer", { tabId, action: "hover", selector: "#go" });
    const hasIndicator = await js(tabId, "!!document.getElementById('browsme-indicator-host')");
    check("page overlay is injected while the agent works", hasIndicator);
    // The tab opened before install is a *user* tab: confined agents can't see or
    // touch it until the user drags it into the agent's group.
    const allTabs = await evalExt("chrome.tabs.query({})");
    const pre = allTabs.find((t) => (t.url || t.pendingUrl || "").includes("pre=1"));
    const agentCtx = await tool("tabs_context", {});
    check(
      "agent tabs_context lists only its own session group",
      agentCtx.success && agentCtx.data.tabs.every((t) => t.groupId === created.data.groupId) && !agentCtx.data.tabs.some((t) => t.id === pre?.id),
      agentCtx.output?.slice(0, 300)
    );
    if (pre) {
      const refused = await tool("computer", { tabId: pre.id, action: "hover", coordinate: [50, 50] });
      check("agent cannot target a user tab outside its group", !refused.success && refused.errorCode === "tab_not_found" && /drag it into/.test(refused.error), JSON.stringify(refused));
      // Simulate the user dragging the tab into the agent's group.
      await evalExt(`chrome.tabs.group({ tabIds: [${pre.id}], groupId: ${created.data.groupId} })`);
      await tool("computer", { tabId: pre.id, action: "hover", coordinate: [50, 50] });
      const injected = await js(pre.id, "!!document.getElementById('browsme-indicator-host')");
      check("user-shared tab (dragged into the group) is usable; overlay injected on demand", injected);
    } else {
      check("user-shared tab (dragged into the group) is usable; overlay injected on demand", false, "pre-install tab not found");
    }
    void preTab;

    // --- reading ---
    const tree = await tool("read_page", { tabId, filter: "interactive" });
    check("read_page lists interactive refs", tree.success && /button "Go" \[ref_\d+\]/.test(tree.output), tree.output?.slice(0, 200));
    const text = await tool("get_page_text", { tabId });
    check("get_page_text keeps line breaks", text.success && /Para one\s*\n+\s*Para two/.test(text.output), JSON.stringify(text.output?.slice(0, 120)));
    const ax = await tool("read_page", { tabId, source: "accessibility", filter: "interactive" });
    const axRef = ax.output?.match(/button "Go" \[(ax_\d+)\]/)?.[1];
    check("read_page source=accessibility returns ax refs", Boolean(axRef), ax.output?.slice(0, 300));

    // --- clicking ---
    const found = await tool("find", { tabId, query: "kapıyı aç" });
    const trRef = found.data?.matches?.[0]?.ref;
    check("find matches Turkish label", found.success && found.data?.matches?.[0]?.name === "Kapıyı Aç", found.output);
    if (trRef) await tool("computer", { tabId, action: "left_click", ref: trRef });
    check("click by ref", (await js(tabId, "window.__trClicks")) === 1);
    await tool("computer", { tabId, action: "left_click", selector: "#go" });
    check("click by CSS selector", (await js(tabId, "window.__clicks")) === 1);
    if (axRef) await tool("computer", { tabId, action: "left_click", ref: axRef });
    check("click by accessibility ref (ax_N)", (await js(tabId, "window.__clicks")) === 2);

    // --- forms ---
    const nameRef = tree.output?.match(/textbox "Your name" \[(ref_\d+)\]/)?.[1] ?? tree.output?.match(/textbox "Name" \[(ref_\d+)\]/)?.[1];
    const agreeRef = tree.output?.match(/checkbox "I agree" \[(ref_\d+)\]/)?.[1];
    const roleRef = tree.output?.match(/combobox "[^"]*" \[(ref_\d+)\]/)?.[1];
    const editorRef = tree.output?.match(/textbox "Notes editor" \[(ref_\d+)\]/)?.[1];
    if (nameRef) await tool("form_input", { tabId, ref: nameRef, value: "Ada" });
    if (agreeRef) await tool("form_input", { tabId, ref: agreeRef, value: true });
    if (roleRef) await tool("form_input", { tabId, ref: roleRef, value: "Admin" });
    if (editorRef) await tool("form_input", { tabId, ref: editorRef, value: "rich text ok" });
    const formState = await js(
      tabId,
      "JSON.stringify([document.getElementById('name').value, document.getElementById('agree').checked, window.__agreeChanges, document.getElementById('role').value, document.getElementById('editor').innerText.trim()])"
    );
    check("form_input text/checkbox/select/contenteditable", formState === JSON.stringify(["Ada", true, 1, "admin", "rich text ok"]), formState);

    // --- screenshots ---
    const shot = await tool("computer", { tabId, action: "screenshot" });
    check(
      "screenshot normalised to CSS pixels on DPR 2",
      shot.success && shot.data.width === shot.data.viewportWidth && shot.data.scale === 1,
      JSON.stringify(shot.data)
    );
    const marked = await tool("computer", { tabId, action: "screenshot", annotate: true });
    check("set-of-marks screenshot lists refs", marked.success && /\[1\] ref_\d+ /.test(marked.output), marked.output?.slice(0, 200));

    // --- HTML5 drag and drop ---
    const from = await rectCenter(tabId, "#card");
    const to = await rectCenter(tabId, "#bin");
    const drag = await tool("computer", { tabId, action: "left_click_drag", start_coordinate: from, coordinate: to });
    const binText = await js(tabId, "document.getElementById('bin').textContent");
    check("HTML5 drag-and-drop completes", drag.success && binText === "dropped:card", `${drag.output} | ${binText}`);

    // --- popups / window.open ---
    const openClick = await tool("computer", { tabId, action: "left_click", selector: "#open" });
    const openOk = await js(tabId, "window.__openOk");
    check("window.open returns a real window during agent clicks", openOk === true, String(openOk));
    check("window.open popup reported as opened tab", (openClick.data?.openedTabs ?? []).some((t) => t.url.includes("via=open")), JSON.stringify(openClick.data?.openedTabs));
    const linkClick = await tool("computer", { tabId, action: "left_click", selector: "#blank" });
    check("target=_blank opens a background tab", (linkClick.data?.openedTabs ?? []).some((t) => t.url.includes("via=link")), JSON.stringify(linkClick.data));

    // --- file chooser + upload ---
    const pick = await tool("computer", { tabId, action: "left_click", selector: "#pick" });
    check("native file picker suppressed and reported", pick.success && pick.data?.fileChooserBlocked === true, pick.output);
    const up = await tool("file_upload", { tabId, selector: "#file", paths: [tmpFile] });
    const fileName = await js(tabId, "document.getElementById('file').files[0]?.name");
    check("file_upload attaches a local file", up.success && fileName === path.basename(tmpFile), `${up.error ?? ""} ${fileName}`);

    // --- cross-origin iframe (OOPIF) ---
    const frames = await tool("list_frames", { tabId });
    const frame = frames.data.frames.find((f) => f.url.includes("frame.html"));
    check("list_frames sees the cross-origin iframe", Boolean(frame));
    if (frame) {
      const title = await tool("javascript_tool", { tabId, frameId: frame.frameId, text: "document.title" });
      check("javascript_tool in CSP-protected OOPIF via CDP context", title.success && title.output === "inner-frame" && title.data?.method === "cdp_context", JSON.stringify(title));
      const inner = await tool("find", { tabId, query: "Inner Button", allFrames: true });
      const m = inner.data?.matches?.find((x) => x.frameId === frame.frameId);
      if (m) await tool("computer", { tabId, action: "left_click", ref: m.ref, frameId: frame.frameId });
      const innerClicks = await js(tabId, "window.__innerClicks", frame.frameId);
      check("click inside cross-origin iframe lands on the element", innerClicks === 1, `match=${JSON.stringify(m)} clicks=${innerClicks}`);
      await js(tabId, "console.error('oopif-console-ok'), 1", frame.frameId);
      await new Promise((r) => setTimeout(r, 300));
      const con = await tool("read_console_messages", { tabId, pattern: "oopif-console-ok" });
      check("console messages captured from OOPIF", con.success && con.output.includes("oopif-console-ok"), con.output);
    }

    // --- agent sessions get their own tab group and never borrow the user's tab ---
    const sess = "E2E Agent · 0001";
    const blocked = await tool("read_page", {}, "Fresh Session");
    check("implicit call without own tab is refused (no user-tab fallback)", !blocked.success && blocked.errorCode === "tab_not_found", JSON.stringify(blocked));
    const sNav = await tool("navigate", { url: `${mainSrv.origin}/?session=1` }, sess);
    const sTabId = sNav.data?.tabId;
    const groupTitle = sTabId
      ? await evalExt(`chrome.tabs.get(${sTabId}).then((t) => t.groupId >= 0 ? chrome.tabGroups.get(t.groupId).then((g) => g.title) : "")`)
      : "";
    check(
      "navigate opens the session's tab in a group named after the session",
      sNav.success && sNav.data?.createdTab && groupTitle.replace(/^(?:⌛|🔔|✅)\s*/u, "") === sess,
      `${JSON.stringify(sNav.data)} group=${groupTitle}`
    );
    const sText = await tool("get_page_text", {}, sess);
    check("later implicit calls stay on the session's own tab", sText.success && sText.data?.tabId === sTabId, JSON.stringify(sText.data));
    const countBefore = (await evalExt("chrome.tabs.query({})")).length;
    await tool("navigate", { url: `${mainSrv.origin}/?session=2` }, sess);
    await tool("navigate", { url: `${mainSrv.origin}/?session=3` }, sess);
    const countAfter = (await evalExt("chrome.tabs.query({})")).length;
    check("repeated navigate reuses the session tab (no duplicate tabs)", countAfter === countBefore, `${countBefore}->${countAfter}`);
    const sCtx = await tool("tabs_context", {}, sess);
    check(
      "session tabs_context lists only its own tab",
      sCtx.output?.includes(`[${sTabId}] (current)`) && sCtx.data?.tabCount === 1,
      sCtx.output?.slice(0, 300)
    );
    if (pre) {
      const preUrlBefore = (await evalExt(`chrome.tabs.get(${pre.id})`)).url;
      const other = await tool("navigate", { tabId: pre.id, url: `${mainSrv.origin}/?hijack=1` }, sess);
      const preUrlAfter = (await evalExt(`chrome.tabs.get(${pre.id})`)).url;
      check(
        "another session cannot navigate a tab outside its own group",
        !other.success && other.errorCode === "tab_not_found" && preUrlAfter === preUrlBefore,
        `${JSON.stringify(other)} before=${preUrlBefore} after=${preUrlAfter}`
      );
    }
    await new Promise((r) => setTimeout(r, 300));
    const doneTitle = await evalExt(`chrome.tabs.get(${sTabId}).then((t) => chrome.tabGroups.get(t.groupId)).then((g) => g.title)`);
    check("idle session group title shows ✅", doneTitle === `✅ ${sess}`, doneTitle);

    // --- table ---
    const table = await tool("extract_table", { tabId, selector: "#t" });
    check("extract_table", table.success && table.data.rows[0]?.Tool === "e2e", table.output);

    // --- downloads ---
    const dl = await tool("downloads_manage", { action: "download", url: `${mainSrv.origin}/download.txt` });
    const dlWait = await tool("downloads_manage", { action: "wait", downloadId: dl.data?.downloadId, timeoutMs: 15000 });
    check("downloads_manage wait reports completion", dl.success && dlWait.success, `${dl.error ?? ""} ${dlWait.error ?? dlWait.output}`);

    // --- clipboard ---
    const cw = await tool("clipboard", { action: "write", text: "browsme-clip-e2e" });
    const cr = await tool("clipboard", { action: "read" });
    check("clipboard write/read round-trip", cw.success && cr.success && cr.output === "browsme-clip-e2e", `${cw.error ?? ""} ${cr.error ?? cr.output}`);

    // --- workflow recorder records trusted agent input ---
    await evalExt(`chrome.runtime.sendMessage({ type: "WORKFLOW_START", tabId: ${tabId} })`);
    await new Promise((r) => setTimeout(r, 300));
    await tool("computer", { tabId, action: "left_click", selector: "#go" });
    await tool("computer", { tabId, action: "scroll", scroll_direction: "down", scroll_amount: 5, coordinate: [400, 400] });
    await new Promise((r) => setTimeout(r, 800));
    const wf = await evalExt(`chrome.runtime.sendMessage({ type: "WORKFLOW_STOP" })`);
    const kinds = (wf?.events ?? []).map((e) => e.kind);
    check("workflow recorder captures click (with selector) and scroll", kinds.includes("click") && kinds.includes("scroll") && wf.events.some((e) => e.selector === "#go"), JSON.stringify(kinds));

    // --- activity badge, Stop, pause ---
    const hanging = tool("javascript_tool", { tabId, text: "new Promise(() => {})" });
    await new Promise((r) => setTimeout(r, 400));
    const badge = await evalExt("chrome.action.getBadgeText({})");
    const state = await evalExt(`chrome.runtime.sendMessage({ type: "GET_STATE" })`);
    check("toolbar badge shows RUN while the agent works", badge === "RUN", badge);
    check("Side Panel state lists the running tool", state.activeTools?.some((a) => a.tool === "javascript_tool"), JSON.stringify(state.activeTools));
    const t0 = Date.now();
    await evalExt(`chrome.runtime.sendMessage({ type: "STOP_AGENT" })`);
    const stopped = await hanging;
    check("Stop aborts a hanging tool immediately", stopped.errorCode === "aborted" && Date.now() - t0 < 3000, JSON.stringify(stopped));

    await evalExt(`chrome.runtime.sendMessage({ type: "PAUSE_AGENT" })`);
    const pausedBadge = await evalExt("chrome.action.getBadgeText({})");
    const held = tool("tabs_context", {});
    let heldDone = false;
    held.then(() => (heldDone = true));
    await new Promise((r) => setTimeout(r, 600));
    const wasHeld = !heldDone;
    await evalExt(`chrome.runtime.sendMessage({ type: "RESUME_AGENT" })`);
    const heldRes = await held;
    check("Take over pauses agent calls until resumed", pausedBadge === "II" && wasHeld && heldRes.success, `badge=${pausedBadge} held=${wasHeld}`);

    // --- logs survive a service-worker restart ---
    const before = (await evalExt(`chrome.runtime.sendMessage({ type: "GET_STATE" })`)).executionLogs.length;
    const targets = await cdp.send("Target.getTargets");
    const sw = targets.targetInfos.find((t) => t.type === "service_worker" && t.url.includes(extId));
    if (sw) {
      await cdp.send("Target.closeTarget", { targetId: sw.targetId }).catch(() => {});
      await new Promise((r) => setTimeout(r, 1500));
    }
    const after = (await evalExt(`chrome.runtime.sendMessage({ type: "GET_STATE" })`)).executionLogs.length;
    check("execution log survives service-worker restart", Boolean(sw) && after >= Math.min(before, 200) && after > 0, `before=${before} after=${after} sw=${Boolean(sw)}`);

    // --- tabs_close answers a 'Leave site?' prompt instead of hanging ---
    const leave = await tool("tabs_create", { url: `${mainSrv.origin}/leave.html` });
    const leaveId = leave.data?.tabId ?? leave.data?.id;
    await new Promise((r) => setTimeout(r, 500));
    await tool("computer", { tabId: leaveId, action: "left_click", selector: "#b" }); // user activation arms beforeunload
    const tc0 = Date.now();
    const closedLeave = await tool("tabs_close", { tabId: leaveId });
    const stillThere = (await cdp.send("Target.getTargets")).targetInfos.some((t) => t.url.includes("/leave.html"));
    check(
      "tabs_close closes a page with a beforeunload prompt without hanging",
      closedLeave.success && !stillThere && Date.now() - tc0 < 8000,
      `${JSON.stringify(closedLeave).slice(0, 200)} still=${stillThere} ms=${Date.now() - tc0}`
    );

    await tool("tabs_close", { closeAgentTabs: true });
  } catch (err) {
    check("e2e run completed without crashing", false, err?.stack || String(err));
    if (stderr) console.error(stderr.split("\n").slice(-15).join("\n"));
  } finally {
    cleanup();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main();
