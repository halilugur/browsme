/**
 * Human-readable action labels shown in the page banner, cursor label, badge
 * title and Side Panel (English source strings; overlays translate them).
 */
export function describeToolAction(toolName: string, args: Record<string, unknown>): string {
  const action = typeof args.action === "string" ? args.action : "";
  if (toolName === "computer") {
    const labels: Record<string, string> = {
      left_click: "Clicking",
      right_click: "Right-clicking",
      middle_click: "Middle-clicking",
      double_click: "Double-clicking",
      triple_click: "Triple-clicking",
      left_click_drag: "Dragging",
      mouse_move: "Moving pointer",
      hover: "Hovering",
      scroll: "Scrolling",
      scroll_to: "Scrolling to element",
      type: "Typing",
      key: "Pressing keys",
      hold_key: "Holding key",
      wait: "Waiting",
      screenshot: "Taking screenshot",
      zoom: "Zooming screenshot"
    };
    return labels[action] ?? `computer ${action}`.trim();
  }
  const labels: Record<string, string> = {
    navigate: "Navigating",
    read_page: "Reading page",
    find: "Finding element",
    form_input: "Filling form",
    get_page_text: "Reading text",
    javascript_tool: "Running script",
    extract_table: "Extracting table",
    wait_for: "Waiting for page",
    file_upload: "Uploading file",
    upload_image: "Uploading image",
    page_pdf: "Printing PDF",
    emulate_device: "Emulating device",
    read_console_messages: "Reading console",
    read_network_requests: "Reading network",
    read_network_response: "Reading response",
    network_intercept: "Intercepting network",
    handle_dialog: "Handling dialog",
    storage_manage: "Reading storage"
  };
  return labels[toolName] ?? toolName;
}
