(async () => {
  const content = document.getElementById("content");
  if (!content) return;

  try {
    const result = await chrome.storage.local.get("exportedGifData");
    const data = result.exportedGifData as
      | {
          base64: string;
          filename: string;
          timestamp: number;
          width?: number;
          height?: number;
          size?: number;
        }
      | undefined;

    if (!data || !data.base64 || !data.filename) {
      throw new Error("No GIF data found. The export may have expired.");
    }
    if (Date.now() - data.timestamp > 300_000) {
      throw new Error("GIF export expired. Please generate a new export.");
    }

    const raw = atob(data.base64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      bytes[i] = raw.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: "image/gif" });
    const blobUrl = URL.createObjectURL(blob);

    const meta = document.createElement("p");
    meta.className = "meta";
    const kb = Math.round(blob.size / 1024);
    meta.textContent = `${data.filename} • ${data.width ?? "?"}×${data.height ?? "?"} • ${kb} KB`;

    const img = document.createElement("img");
    img.src = blobUrl;
    img.alt = data.filename;

    const btn = document.createElement("a");
    btn.className = "btn";
    btn.href = blobUrl;
    btn.download = data.filename;
    btn.textContent = "Download GIF";

    content.append(meta, img, btn);
    document.title = `${data.filename} — Browsme GIF`;

    await chrome.storage.local.remove("exportedGifData");
  } catch (err) {
    const errDiv = document.createElement("div");
    errDiv.className = "error";
    errDiv.textContent = err instanceof Error ? err.message : String(err);
    content.appendChild(errDiv);
  }
})();
