import readline from "node:readline";
import { TOOL_DEFINITIONS, type ToolResult } from "@browsme/shared";

const baseUrl = (process.env.BROWSME_BRIDGE_URL || "http://127.0.0.1:9229").replace(/\/$/, "");
const token = process.env.BROWSME_TOKEN || "";
const MAX_DATA_CHARS = 60_000;

function sendRpc(id: unknown, result: unknown) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

function sendError(id: unknown, code: number, message: string) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
}

async function fetchTools() {
  try {
    const res = await fetch(`${baseUrl}/api/tools`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    if (res.ok) {
      const data = (await res.json()) as { tools: typeof TOOL_DEFINITIONS };
      return data.tools;
    }
  } catch {
    // Fallback to built-in definitions if bridge not started yet
  }
  return TOOL_DEFINITIONS;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}/api/tool`, {
    method: "POST",
    headers,
    body: JSON.stringify({ tool: name, args })
  });
  return (await res.json()) as ToolResult;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req: { id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  if (req.id === undefined) return;

  try {
    if (req.method === "initialize") {
      sendRpc(req.id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "browsme-mcp", version: "1.0.0" }
      });
      return;
    }

    if (req.method === "ping") {
      sendRpc(req.id, {});
      return;
    }

    if (req.method === "tools/list") {
      const tools = await fetchTools();
      sendRpc(req.id, {
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema
        }))
      });
      return;
    }

    if (req.method === "tools/call") {
      const params = req.params || {};
      const name = String(params.name || "");
      const args =
        typeof params.arguments === "object" && params.arguments !== null
          ? (params.arguments as Record<string, unknown>)
          : {};
      const res = await callTool(name, args);
      const content: Array<Record<string, unknown>> = [];
      if (res.output) content.push({ type: "text", text: res.output });
      if (res.error) content.push({ type: "text", text: `Error (${res.errorCode || "error"}): ${res.error}` });
      if (res.images) {
        for (const img of res.images) {
          content.push({ type: "image", data: img.data, mimeType: img.mimeType });
        }
      }
      // Many tools (cookies, downloads, bookmarks, find, page_pdf, ...) return their
      // actual payload in `data`; without it MCP clients only saw "Found 3 cookie(s)."
      if (res.data !== undefined && res.data !== null) {
        let dataText = "";
        try {
          dataText = JSON.stringify(res.data, null, 2);
        } catch {
          dataText = "";
        }
        if (dataText && dataText !== "{}" && !(res.output && res.output.includes(dataText))) {
          content.push({
            type: "text",
            text:
              dataText.length > MAX_DATA_CHARS
                ? `${dataText.slice(0, MAX_DATA_CHARS)}\n…[data truncated at ${MAX_DATA_CHARS} of ${dataText.length} chars]`
                : dataText
          });
        }
      }
      if (content.length === 0) {
        content.push({ type: "text", text: JSON.stringify({ ok: res.success }) });
      }
      sendRpc(req.id, { content, isError: !res.success });
      return;
    }

    sendError(req.id, -32601, `Method not found: ${req.method}`);
  } catch (err) {
    sendError(req.id, -32000, err instanceof Error ? err.message : String(err));
  }
});
