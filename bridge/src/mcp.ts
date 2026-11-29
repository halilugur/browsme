import readline from "node:readline";
import { TOOL_DEFINITIONS, type ToolResult } from "@browsme/shared";
import { handleMcpMessage, type McpRequest } from "./mcpCore.js";

const baseUrl = (process.env.BROWSME_BRIDGE_URL || "http://127.0.0.1:9229").replace(/\/$/, "");
const token = process.env.BROWSME_TOKEN || "";

function authHeaders(): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function listTools() {
  try {
    const res = await fetch(`${baseUrl}/api/tools`, { headers: authHeaders() });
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
  const res = await fetch(`${baseUrl}/api/tool`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ tool: name, args })
  });
  if (res.status === 401) {
    return {
      success: false,
      error: "Browsme bridge requires an API token: set BROWSME_TOKEN for the MCP server.",
      errorCode: "permission_denied"
    };
  }
  return (await res.json()) as ToolResult;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  if (!line.trim()) return;
  let req: McpRequest;
  try {
    req = JSON.parse(line) as McpRequest;
  } catch {
    process.stdout.write(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n"
    );
    return;
  }
  const resp = await handleMcpMessage(req, { listTools, callTool });
  if (resp) process.stdout.write(JSON.stringify(resp) + "\n");
});
