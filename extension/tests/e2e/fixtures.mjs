// Fixture pages for the real-Chrome E2E run. Served by run.mjs on two origins
// (127.0.0.1 and localhost) so the iframe is cross-site, i.e. an out-of-process
// iframe (OOPIF) under Chrome's site isolation.

export function mainPage(frameOrigin) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Browsme E2E</title>
<style>
  body { font: 14px system-ui, sans-serif; margin: 16px; }
  .box { width: 120px; height: 60px; border: 2px solid #333; display: inline-flex; align-items: center; justify-content: center; margin: 8px; }
  #bin { width: 220px; }
  iframe { width: 320px; height: 120px; border: 1px solid #999; margin-left: 24px; }
  #tall { height: 1400px; }
</style>
</head>
<body>
  <h1>E2E fixture</h1>
  <p id="p1">Para one</p>
  <p id="p2">Para two</p>
  <label for="name">Name</label> <input id="name" type="text" placeholder="Your name" />
  <label><input id="agree" type="checkbox" /> I agree</label>
  <select id="role"><option value="viewer">Viewer</option><option value="admin">Admin</option></select>
  <div id="editor" contenteditable="true" role="textbox" aria-label="Notes editor">start</div>
  <button id="go" type="button">Go</button>
  <button id="tr" type="button">Kapıyı Aç</button>
  <button id="open" type="button">Open popup</button>
  <a id="blank" href="/popup.html?via=link" target="_blank">Blank link</a>
  <button id="pick" type="button">Choose file</button>
  <input id="file" type="file" style="display:none" />
  <div>
    <div id="card" class="box" draggable="true">card</div>
    <div id="bin" class="box">empty</div>
  </div>
  <iframe id="xframe" src="${frameOrigin}/frame.html" title="cross-origin frame"></iframe>
  <table id="t"><thead><tr><th>Tool</th><th>Status</th></tr></thead><tbody><tr><td>e2e</td><td>ok</td></tr></tbody></table>
  <div id="tall"></div>
  <div id="bottom">bottom</div>
<script>
  window.__clicks = 0;
  window.__trClicks = 0;
  window.__agreeChanges = 0;
  window.__openOk = null;
  document.getElementById("go").addEventListener("click", () => window.__clicks++);
  document.getElementById("tr").addEventListener("click", () => window.__trClicks++);
  document.getElementById("agree").addEventListener("change", () => window.__agreeChanges++);
  document.getElementById("open").addEventListener("click", () => {
    const w = window.open("/popup.html?via=open", "_blank");
    window.__openOk = !!w;
  });
  document.getElementById("pick").addEventListener("click", () => document.getElementById("file").click());
  const card = document.getElementById("card");
  const bin = document.getElementById("bin");
  card.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", "card"));
  bin.addEventListener("dragover", (e) => e.preventDefault());
  bin.addEventListener("drop", (e) => {
    e.preventDefault();
    bin.textContent = "dropped:" + e.dataTransfer.getData("text/plain");
  });
</script>
</body>
</html>`;
}

export const framePage = `<!doctype html>
<html><head><meta charset="utf-8" /><title>inner-frame</title>
<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'nonce-e2e'" />
</head>
<body style="margin:0;font:13px system-ui">
  <button id="inner" type="button" style="margin:20px">Inner Button</button>
  <script nonce="e2e">
    window.__innerClicks = 0;
    document.getElementById("inner").addEventListener("click", () => window.__innerClicks++);
  </script>
</body></html>`;

export const popupPage = `<!doctype html><html><head><title>popup</title></head><body>popup</body></html>`;
