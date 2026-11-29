import { describe, expect, it } from "vitest";
import {
  TOOL_DEFINITIONS,
  createToolError,
  createToolResponse,
  getToolDefinition,
  parseBridgeMessage,
  validateToolArgs
} from "@browsme/shared";

describe("Bridge wire protocol and tool schemas", () => {
  it("defines all 38 expected browser tools with valid schemas", () => {
    expect(TOOL_DEFINITIONS.length).toBe(38);
    const names = new Set(TOOL_DEFINITIONS.map((t) => t.name));
    for (const expected of [
      "computer",
      "browser_batch",
      "wait_for",
      "read_page",
      "find",
      "form_input",
      "get_page_text",
      "javascript_tool",
      "extract_table",
      "navigate",
      "tabs_context",
      "tabs_create",
      "tabs_close",
      "tabs_activate",
      "tabs_group",
      "resize_window",
      "emulate_device",
      "list_frames",
      "read_console_messages",
      "read_network_requests",
      "read_network_response",
      "network_intercept",
      "handle_dialog",
      "gif_creator",
      "file_upload",
      "upload_image",
      "page_pdf",
      "cookies_manage",
      "storage_manage",
      "downloads_manage",
      "history_search",
      "bookmarks_manage",
      "shortcuts_list",
      "shortcuts_execute",
      "shortcuts_save",
      "shortcuts_delete",
      "workflow_recorder",
      "clipboard"
    ]) {
      expect(names.has(expected)).toBe(true);
    }
  });

  it("validates tool arguments against schema constraints", () => {
    const computerDef = getToolDefinition("computer")!;
    expect(validateToolArgs(computerDef, { action: "screenshot", scale: 0.5 }).valid).toBe(true);
    expect(validateToolArgs(computerDef, { action: "invalid_act" }).valid).toBe(false);
    expect(validateToolArgs(computerDef, { action: "wait", duration: 99 }).valid).toBe(false);
    expect(validateToolArgs(computerDef, {}).valid).toBe(false);
  });

  it("parses valid and rejects malformed bridge messages", () => {
    const ping = parseBridgeMessage('{"type":"ping","timestamp":123}');
    expect(ping.ok).toBe(true);

    const req = parseBridgeMessage(
      JSON.stringify({
        type: "tool_request",
        id: "req_1",
        tool: "navigate",
        args: { url: "https://example.com" }
      })
    );
    expect(req.ok).toBe(true);
    if (req.ok && req.message.type === "tool_request") {
      expect(req.message.tool).toBe("navigate");
    }

    expect(parseBridgeMessage("{bad json").ok).toBe(false);
    expect(parseBridgeMessage({ type: "tool_request", id: "", tool: "x" }).ok).toBe(false);
  });

  it("constructs tool response and error envelopes", () => {
    const okResp = createToolResponse("1", "navigate", { success: true, output: "Done" });
    expect(okResp.type).toBe("tool_response");
    expect(okResp.result.success).toBe(true);

    const errResp = createToolError("2", "find", "boom", "invalid_arguments");
    expect(errResp.result.success).toBe(false);
    expect(errResp.result.errorCode).toBe("invalid_arguments");
  });
});
