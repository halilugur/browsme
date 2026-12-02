import type { ToolDefinition, ToolResult } from "@browsme/shared";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_DATA_CHARS = 60_000;

export interface McpRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface McpResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface McpBackend {
  listTools(): Promise<Array<Pick<ToolDefinition, "name" | "description" | "inputSchema">>>;
  callTool(name: string, args: Record<string, unknown>, session?: string): Promise<ToolResult>;
}

/** "claude-code" -> "Claude Code". */
export function prettifyClientName(raw: string): string {
  const words = raw
    .replace(/[-_.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  return words.map((w) => (w.length <= 3 && w === w.toUpperCase() ? w : w[0]!.toUpperCase() + w.slice(1))).join(" ");
}

/**
 * Session label for an MCP connection: BROWSME_SESSION wins verbatim; otherwise
 * the client's name plus a short id so two windows of the same client get
 * separate tab groups (e.g. "Claude Code · 3fa2").
 */
export function mcpSessionLabel(clientName: unknown, override?: string): string {
  if (override && override.trim()) return override.trim().slice(0, 40);
  const base = typeof clientName === "string" && clientName.trim() ? prettifyClientName(clientName) : "MCP";
  const suffix = Math.random().toString(16).slice(2, 6);
  return `${base.slice(0, 32)} · ${suffix}`;
}

/** Convert a Browsme ToolResult into MCP `tools/call` content. */
export function toolResultToMcpContent(res: ToolResult): {
  content: Array<Record<string, unknown>>;
  isError: boolean;
} {
  const content: Array<Record<string, unknown>> = [];
  if (res.output) content.push({ type: "text", text: res.output });
  if (res.error) content.push({ type: "text", text: `Error (${res.errorCode || "error"}): ${res.error}` });
  for (const img of res.images ?? []) {
    content.push({ type: "image", data: img.data, mimeType: img.mimeType });
  }
  // Many tools (cookies, downloads, bookmarks, find, page_pdf, ...) return their
  // payload in `data`; without it MCP clients only saw "Found 3 cookie(s)."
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
  if (content.length === 0) content.push({ type: "text", text: JSON.stringify({ ok: res.success }) });
  return { content, isError: !res.success };
}

/** Handle one JSON-RPC message. Returns null for notifications (no id). */
export async function handleMcpMessage(
  req: McpRequest,
  backend: McpBackend,
  session?: string
): Promise<McpResponse | null> {
  if (req.id === undefined) return null;
  const id = req.id;
  const ok = (result: unknown): McpResponse => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string): McpResponse => ({ jsonrpc: "2.0", id, error: { code, message } });
  try {
    switch (req.method) {
      case "initialize": {
        const requested = typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : "";
        return ok({
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: "browsme-mcp", version: "1.0.1" }
        });
      }
      case "ping":
        return ok({});
      case "tools/list": {
        const tools = await backend.listTools();
        return ok({
          tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))
        });
      }
      case "tools/call": {
        const params = req.params || {};
        const name = String(params.name || "");
        if (!name) return fail(-32602, "tools/call requires 'name'.");
        const args =
          typeof params.arguments === "object" && params.arguments !== null && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        return ok(toolResultToMcpContent(await backend.callTool(name, args, session)));
      }
      default:
        return fail(-32601, `Method not found: ${String(req.method)}`);
    }
  } catch (err) {
    return fail(-32000, err instanceof Error ? err.message : String(err));
  }
}
