import fs from "node:fs";
import type { ToolResult } from "@browsme/shared";

const baseUrl = (process.env.BROWSME_BRIDGE_URL || "http://127.0.0.1:9229").replace(/\/$/, "");
const token = process.env.BROWSME_TOKEN || "";
let session = process.env.BROWSME_SESSION?.trim() || "CLI";

function headers(): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function main() {
  const argv = process.argv.slice(2);
  let outFile: string | undefined;
  let timeoutMs: number | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--out" && argv[i + 1]) {
      outFile = argv[++i];
    } else if (arg === "--session" && argv[i + 1]) {
      session = argv[++i]!.trim() || session;
    } else if (arg === "--timeout" && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isFinite(parsed) && parsed > 0) timeoutMs = parsed;
    } else {
      positional.push(arg);
    }
  }

  const cmd = positional[0];
  if (!cmd || cmd === "help" || cmd === "--help") {
    console.log(
      [
        "Usage:",
        "  browsme status",
        "  browsme tools",
        "  browsme <toolName> ['{\"key\":\"value\"}'] [--out image.png] [--timeout 120000] [--session NAME]",
        "",
        "Calls share one agent session (default 'CLI', or $BROWSME_SESSION) whose tabs",
        "live in their own tab group; start with tabs_create or navigate."
      ].join("\n")
    );
    return;
  }

  if (cmd === "status") {
    const res = await fetch(`${baseUrl}/api/status`, { headers: headers() });
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === "tools") {
    const res = await fetch(`${baseUrl}/api/tools`, { headers: headers() });
    const data = (await res.json()) as { tools: Array<{ name: string; category: string; description: string }> };
    for (const t of data.tools) {
      console.log(`${t.name.padEnd(24)} [${t.category}] ${t.description.slice(0, 80)}`);
    }
    return;
  }

  const rawArgs = positional[1] ? (JSON.parse(positional[1]) as Record<string, unknown>) : {};
  const res = await fetch(`${baseUrl}/api/tool`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({
      tool: cmd,
      args: rawArgs,
      session,
      ...(timeoutMs !== undefined ? { timeoutMs } : {})
    })
  });
  const result = (await res.json()) as ToolResult;

  if (outFile && result.images?.[0]?.data) {
    fs.writeFileSync(outFile, Buffer.from(result.images[0].data, "base64"));
    console.log(`Saved image to ${outFile}`);
  }

  const sanitized = {
    ...result,
    images: result.images?.map((img) => ({
      ...img,
      data: `<base64 ${img.data.length} chars>`
    }))
  };
  console.log(JSON.stringify(sanitized, null, 2));
  if (!result.success) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
