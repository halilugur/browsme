import type { ToolCategory, ToolRiskLevel } from "./types.js";

export interface JsonSchemaProperty {
  type?: string | string[];
  description?: string;
  enum?: string[];
  items?: JsonSchemaProperty | Record<string, unknown>;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  default?: unknown;
}

export interface ToolDefinition {
  name: string;
  category: ToolCategory;
  riskLevel: ToolRiskLevel;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, JsonSchemaProperty>;
    required: string[];
  };
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "computer",
    category: "interaction",
    riskLevel: "write",
    description:
      "Use mouse, keyboard, and screenshot actions on a browser tab via Chrome DevTools Protocol. Supports clicking, double/triple/right clicking, dragging, hovering, scrolling, typing Unicode/ASCII text, key chords (cmd+a, ctrl+shift+r), waiting, taking scaled screenshots, and zooming into regions.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "left_click",
            "right_click",
            "middle_click",
            "double_click",
            "triple_click",
            "left_mouse_down",
            "left_mouse_up",
            "left_click_drag",
            "mouse_move",
            "hover",
            "scroll",
            "scroll_to",
            "type",
            "key",
            "hold_key",
            "cursor_position",
            "wait",
            "screenshot",
            "zoom"
          ],
          description: "The browser interaction action to perform."
        },
        coordinate_space: {
          type: "string",
          enum: ["viewport", "screenshot"],
          description: "Coordinate frame of 'coordinate'/'start_coordinate' (default 'viewport'). If 'screenshot', converts using the last captured screenshot scale."
        },
        tabId: {
          type: "number",
          description: "Target Chrome tab ID. Omit or call tabs_context to use the active tab."
        },
        coordinate: {
          type: "array",
          items: { type: "number" },
          minItems: 2,
          maxItems: 2,
          description: "[x, y] viewport coordinates in CSS pixels."
        },
        start_coordinate: {
          type: "array",
          items: { type: "number" },
          minItems: 2,
          maxItems: 2,
          description: "[x, y] starting coordinates for left_click_drag."
        },
        ref: {
          type: "string",
          description: "Element reference ID from read_page/find (alternative to coordinate for clicks/hover; scroll_to needs ref or selector)."
        },
        selector: {
          type: "string",
          description:
            "CSS selector (pierces open shadow roots) as a durable alternative to ref/coordinate for clicks, hover, scroll_to and element screenshots. If both selector and coordinate are given, coordinate is the fallback when the selector matches nothing."
        },
        frameId: {
          type: "number",
          description: "Optional iframe frameId when resolving ref (default 0 = top frame)."
        },
        modifiers: {
          type: "string",
          description: "Modifier keys for click actions: shift, ctrl, alt, cmd/meta (e.g., 'ctrl+shift')."
        },
        text: {
          type: "string",
          description: "Text to type (for 'type') or space-separated key sequence/chords (for 'key', e.g., 'cmd+a Backspace')."
        },
        repeat: {
          type: "number",
          minimum: 1,
          maximum: 100,
          description: "Number of times to repeat key sequence (default 1)."
        },
        duration: {
          type: "number",
          minimum: 0,
          maximum: 30,
          description: "Duration in seconds for 'wait' (0..30) or 'hold_key' (0.05..10)."
        },
        scroll_direction: {
          type: "string",
          enum: ["up", "down", "left", "right"],
          description: "Direction for 'scroll' action."
        },
        scroll_amount: {
          type: "number",
          minimum: 1,
          maximum: 10,
          description: "Wheel ticks (1..10, default 3) for 'scroll' action."
        },
        region: {
          type: "array",
          items: { type: "number" },
          minItems: 4,
          maxItems: 4,
          description: "[x0, y0, x1, y1] viewport crop rectangle for 'zoom' action."
        },
        scale: {
          type: "number",
          minimum: 0.1,
          maximum: 1,
          description: "Scale factor in [0.1, 1] for 'screenshot' or 'zoom' (default 1)."
        },
        fullPage: {
          type: "boolean",
          description: "Capture the entire scrollable page (for 'screenshot' action, default false)."
        },
        annotate: {
          type: "boolean",
          description:
            "Set-of-marks: draw numbered boxes over visible interactive elements on the 'screenshot' and list each number with its element ref (click with ref, no coordinate guessing)."
        }
      },
      required: ["action"]
    }
  },
  {
    name: "read_page",
    category: "dom",
    riskLevel: "read",
    description:
      "Generate an accessibility tree representation of a tab or iframe with stable WeakRef element refs (ref_1, ref_2, ...).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        frameId: { type: "number", description: "Target frameId (default 0 = main frame)." },
        filter: {
          type: "string",
          enum: ["interactive", "all"],
          description: "'interactive' for buttons/links/inputs only, or 'all' (default)."
        },
        depth: { type: "number", minimum: 1, maximum: 50, description: "Maximum DOM tree depth (default 15)." },
        max_chars: { type: "number", minimum: 500, description: "Max output characters (default 50000)." },
        ref_id: { type: "string", description: "Focus tree output on a specific element ref." },
        source: {
          type: "string",
          enum: ["dom", "accessibility"],
          description:
            "'dom' (default): fast heuristic tree with ref_N refs. 'accessibility': Chrome's computed accessibility tree via CDP (exact roles/names, ARIA, labels) with ax_N refs usable in every tool that takes 'ref' (main frame)."
        }
      },
      required: []
    }
  },
  {
    name: "find",
    category: "dom",
    riskLevel: "read",
    description:
      "Find elements on a page using natural language (e.g., 'search bar', 'sign in button', 'email input'). Uses local semantic token and role matching across main frame or all iframes.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural language description or text to search for." },
        tabId: { type: "number", description: "Target tab ID." },
        frameId: { type: "number", description: "Specific frameId to search (ignored if allFrames is true)." },
        allFrames: { type: "boolean", description: "Search across all iframes on the page (default false)." }
      },
      required: ["query"]
    }
  },
  {
    name: "form_input",
    category: "dom",
    riskLevel: "write",
    description:
      "Set values in form controls (input, textarea, select, checkbox, radio, contenteditable) by element ref, triggering React/Vue-compatible input and change events.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Element ref ID from read_page or find." },
        value: { type: ["string", "boolean", "number"], description: "Value to set (boolean for checkboxes, string/number for inputs/selects)." },
        tabId: { type: "number", description: "Target tab ID." },
        frameId: { type: "number", description: "Target frameId (default 0)." }
      },
      required: ["ref", "value"]
    }
  },
  {
    name: "get_page_text",
    category: "dom",
    riskLevel: "read",
    description:
      "Extract clean plain text from a page, prioritizing <article>, <main>, or [role='main'] content over navigation chrome.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        frameId: { type: "number", description: "Target frameId (default 0)." },
        max_chars: { type: "number", minimum: 200, description: "Max characters (default 50000)." }
      },
      required: []
    }
  },
  {
    name: "javascript_tool",
    category: "dom",
    riskLevel: "sensitive",
    description:
      "Execute JavaScript in the page's MAIN world (with top-level await & REPL expression return via CDP, or MAIN-world frame execution when frameId > 0).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["javascript_exec"], description: "Must be 'javascript_exec'." },
        text: { type: "string", description: "JavaScript code to execute." },
        tabId: { type: "number", description: "Target tab ID." },
        frameId: { type: "number", description: "Optional frameId (default 0 uses CDP Runtime.evaluate REPL)." }
      },
      required: ["text"]
    }
  },
  {
    name: "navigate",
    category: "navigation",
    riskLevel: "write",
    description:
      "Navigate a tab to a URL (auto-adds https://) or go 'back', 'forward', or 'reload'. Without tabId it uses this session's tab, opening one in the session's tab group on first use.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Destination URL or 'back' / 'forward' / 'reload'." },
        tabId: {
          type: "number",
          description: "Tab in your session group to navigate (omit to use your session tab, created on first use)."
        },
        waitUntilLoad: { type: "boolean", description: "Wait briefly for navigation to complete (default true)." },
        beforeunloadPolicy: {
          type: "string",
          enum: ["accept", "dismiss"],
          description: "How to automatically handle any beforeunload confirmation dialog during navigation (default 'accept')."
        }
      },
      required: ["url"]
    }
  },
  {
    name: "tabs_context",
    category: "navigation",
    riskLevel: "read",
    description:
      "Get this session's tab group and the tab IDs inside it. CRITICAL: call it at least once before other browser tools so you know which tabs exist. Agents only see and can only target tabs in their own group (named after the session); each new conversation should open its own tab (createIfEmpty: true, tabs_create or navigate) rather than reuse tabs, unless the user asks. The Side Panel sees all tabs.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional reference tab ID." },
        includeWindows: { type: "boolean", description: "Include open window metadata (default true)." },
        createIfEmpty: {
          type: "boolean",
          description:
            "Agents: create this session's tab group with an empty tab if it does not exist yet (no effect if it exists)."
        }
      },
      required: []
    }
  },
  {
    name: "tabs_create",
    category: "navigation",
    riskLevel: "write",
    description:
      "Open a new background tab in this agent session's own tab group (named after the session) and make it the session's working tab.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Initial URL to open (default chrome://newtab or about:blank)." },
        active: {
          type: "boolean",
          description:
            "Whether to focus/activate the newly created tab (default false — opens quietly in the background without stealing window focus; only pass true when the user explicitly asks to view the tab)."
        },
        windowId: { type: "number", description: "Target window ID." },
        group: { type: "boolean", description: "Add to the Browsme tab group (agents: always their session group)." }
      },
      required: []
    }
  },
  {
    name: "tabs_close",
    category: "navigation",
    riskLevel: "write",
    description: "Close one or more tabs by ID, or close all agent-created tabs.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Single tab ID to close." },
        tabIds: { type: "array", items: { type: "number" }, description: "Multiple tab IDs to close." },
        closeAgentTabs: {
          type: "boolean",
          description: "Close all non-pinned, non-audible tabs created by the agent in this session."
        }
      },
      required: []
    }
  },
  {
    name: "tabs_activate",
    category: "navigation",
    riskLevel: "write",
    description:
      "Select the agent's current working tab (or optionally switch Chrome's visible tab / focus its window).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Tab ID to select or activate." },
        bringToFront: {
          type: "boolean",
          description:
            "Actually switch Chrome's visible tab. Default false for agents — background tools work without activation; true from Side Panel."
        },
        focusWindow: {
          type: "boolean",
          description:
            "Also bring the Chrome window to the OS foreground when bringToFront is true (default false for agents, true from Side Panel)."
        }
      },
      required: ["tabId"]
    }
  },
  {
    name: "tabs_group",
    category: "navigation",
    riskLevel: "write",
    description: "Group tabs together with an optional title and color, or ungroup tabs.",
    inputSchema: {
      type: "object",
      properties: {
        tabIds: { type: "array", items: { type: "number" }, description: "Tab IDs to group or ungroup." },
        title: { type: "string", description: "Tab group title." },
        color: {
          type: "string",
          enum: ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"],
          description: "Tab group color."
        },
        ungroup: { type: "boolean", description: "If true, remove the tabs from their group." }
      },
      required: ["tabIds"]
    }
  },
  {
    name: "resize_window",
    category: "navigation",
    riskLevel: "write",
    description: "Resize or reposition the browser window containing a tab.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Tab ID inside target window." },
        width: { type: "number", minimum: 200, description: "Window width in pixels." },
        height: { type: "number", minimum: 200, description: "Window height in pixels." },
        state: {
          type: "string",
          enum: ["normal", "minimized", "maximized", "fullscreen"],
          description: "Optional window state."
        }
      },
      required: []
    }
  },
  {
    name: "list_frames",
    category: "navigation",
    riskLevel: "read",
    description: "List all frames and iframes inside a tab with their frameId, parentFrameId, and URL.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." }
      },
      required: []
    }
  },
  {
    name: "read_console_messages",
    category: "diagnostics",
    riskLevel: "read",
    description: "Read captured browser console logs and uncaught exceptions for a tab.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        pattern: { type: "string", description: "Regex or substring filter for message text." },
        onlyErrors: { type: "boolean", description: "Only return error and exception messages." },
        limit: { type: "number", minimum: 1, maximum: 500, description: "Maximum entries to return (default 100)." },
        clear: { type: "boolean", description: "Clear stored console messages after reading." }
      },
      required: []
    }
  },
  {
    name: "read_network_requests",
    category: "diagnostics",
    riskLevel: "read",
    description: "Read captured HTTP network requests (XHR, Fetch, document, media) for a tab with sensitive query parameters redacted.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        urlPattern: { type: "string", description: "Filter requests whose URL contains this substring." },
        limit: { type: "number", minimum: 1, maximum: 500, description: "Maximum entries to return (default 100)." },
        clear: { type: "boolean", description: "Clear stored network requests after reading." }
      },
      required: []
    }
  },
  {
    name: "handle_dialog",
    category: "diagnostics",
    riskLevel: "sensitive",
    description: "Inspect or respond to an open JavaScript alert, confirm, prompt, or configure automatic beforeunload dialog policy on a tab.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        action: {
          type: "string",
          enum: ["accept", "dismiss", "get", "set_beforeunload_policy"],
          description: "'get' inspects open dialog; 'accept'/'dismiss' resolves it; 'set_beforeunload_policy' sets automatic beforeunload handling."
        },
        policy: {
          type: "string",
          enum: ["accept", "dismiss"],
          description: "Policy for 'set_beforeunload_policy'."
        },
        promptText: { type: "string", description: "Optional input text when accepting a prompt() dialog." }
      },
      required: ["action"]
    }
  },
  {
    name: "gif_creator",
    category: "media",
    riskLevel: "write",
    description:
      "Record browser automation actions and screenshots, then export an animated GIF with click indicators, drag arrows, action labels, progress bar, and watermark.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["start_recording", "stop_recording", "export", "clear"],
          description: "GIF recording action."
        },
        tabId: { type: "number", description: "Tab ID to associate with recording." },
        download: { type: "boolean", description: "Download the exported GIF file (default true if no coordinate given)." },
        coordinate: {
          type: "array",
          items: { type: "number" },
          minItems: 2,
          maxItems: 2,
          description: "Optional [x, y] drop target to drag-drop the exported GIF onto the page."
        },
        filename: { type: "string", description: "Filename for exported GIF." },
        options: {
          type: "object",
          properties: {
            showClickIndicators: { type: "boolean" },
            showDragPaths: { type: "boolean" },
            showActionLabels: { type: "boolean" },
            showProgressBar: { type: "boolean" },
            showWatermark: { type: "boolean" },
            quality: { type: "number", minimum: 1, maximum: 30 }
          },
          description: "Overlay rendering options."
        }
      },
      required: ["action"]
    }
  },
  {
    name: "file_upload",
    category: "media",
    riskLevel: "sensitive",
    description:
      "Upload local files into an <input type='file'> or drag-and-drop coordinate. Prefer 'paths' (absolute local file paths via CDP DOM.setFileInputFiles — unlimited size, zero base64 overhead); inline base64 'files' are also supported via automatic chunked transfer (up to ~256 MB).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        ref: {
          type: "string",
          description: "Element ref ID of the file input or its wrapping <label>/button."
        },
        selector: {
          type: "string",
          description:
            "CSS selector of the <input type='file'> element (optional fallback when ref is unavailable; pierces open shadow roots)."
        },
        coordinate: {
          type: "array",
          items: { type: "number" },
          minItems: 2,
          maxItems: 2,
          description:
            "Target [x, y] viewport coordinate for drag-and-drop upload when no file input ref/selector is targeted."
        },
        frameId: { type: "number", description: "Target frameId (default 0)." },
        paths: {
          type: "array",
          items: { type: "string" },
          description:
            "Local file paths on disk attached directly via CDP DOM.setFileInputFiles (recommended; supports unlimited file sizes)."
        },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              data: { type: "string" },
              mimeType: { type: "string" }
            },
            required: ["name", "data"]
          },
          description: "Base64-encoded files (with or without data URL prefix); automatically chunked."
        }
      },
      required: []
    }
  },
  {
    name: "upload_image",
    category: "media",
    riskLevel: "sensitive",
    description:
      "Upload a previously captured screenshot (by imageId) or a local image file (by filePath, unlimited size via CDP) into a file input (ref/selector) or drag-and-drop onto a page coordinate.",
    inputSchema: {
      type: "object",
      properties: {
        imageId: { type: "string", description: "Image ID returned by a prior screenshot/zoom call." },
        filePath: {
          type: "string",
          description: "Local image file path on disk (attached directly via CDP; unlimited size)."
        },
        tabId: { type: "number", description: "Target tab ID." },
        ref: { type: "string", description: "Target file input ref (provide ref, selector, or coordinate)." },
        selector: { type: "string", description: "CSS selector of the target file input." },
        coordinate: {
          type: "array",
          items: { type: "number" },
          minItems: 2,
          maxItems: 2,
          description: "Target [x, y] coordinate for drag-drop upload (provide ref, selector, or coordinate)."
        },
        frameId: { type: "number", description: "Target frameId when using ref/selector (default 0)." },
        filename: { type: "string", description: "Filename to assign (default 'image.png')." }
      },
      required: []
    }
  },
  {
    name: "page_pdf",
    category: "media",
    riskLevel: "write",
    description: "Render the current tab to a PDF via CDP Page.printToPDF and return base64 or trigger download.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        landscape: { type: "boolean", description: "Landscape orientation (default false)." },
        printBackground: { type: "boolean", description: "Include CSS backgrounds (default true)." },
        scale: { type: "number", minimum: 0.1, maximum: 2, description: "Page scale (default 1)." },
        download: { type: "boolean", description: "Trigger browser download (default false)." },
        filename: { type: "string", description: "Filename when downloading." }
      },
      required: []
    }
  },
  {
    name: "cookies_manage",
    category: "browser_data",
    riskLevel: "sensitive",
    description: "Read, set, or remove browser cookies using chrome.cookies.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["get", "set", "remove"], description: "Cookie operation." },
        url: { type: "string", description: "URL associated with the cookie (defaults to active tab URL for 'get')." },
        domain: { type: "string", description: "Filter by domain for 'get', or cookie domain for 'set'." },
        name: { type: "string", description: "Cookie name." },
        value: { type: "string", description: "Cookie value (for 'set')." },
        path: { type: "string", description: "Cookie path (default '/')." },
        secure: { type: "boolean" },
        httpOnly: { type: "boolean" },
        sameSite: { type: "string", enum: ["no_restriction", "lax", "strict", "unspecified"] },
        expirationDate: { type: "number", description: "Unix timestamp in seconds." }
      },
      required: ["action"]
    }
  },
  {
    name: "storage_manage",
    category: "browser_data",
    riskLevel: "sensitive",
    description: "Read, set, remove, or clear localStorage or sessionStorage in a tab/frame.",
    inputSchema: {
      type: "object",
      properties: {
        storage: { type: "string", enum: ["local", "session"], description: "Storage area." },
        action: { type: "string", enum: ["get", "get_all", "set", "remove", "clear"], description: "Storage action." },
        tabId: { type: "number", description: "Target tab ID." },
        frameId: { type: "number", description: "Target frameId (default 0)." },
        key: { type: "string", description: "Storage key (for get/set/remove)." },
        value: { type: "string", description: "Storage value (for set)." }
      },
      required: ["storage", "action"]
    }
  },
  {
    name: "downloads_manage",
    category: "browser_data",
    riskLevel: "sensitive",
    description: "List recent downloads, start a download, cancel, open, or reveal in Finder/folder.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "download", "cancel", "open", "show", "wait"],
          description: "Download operation. 'wait' blocks until a download completes or fails (downloadId, or the most recent download)."
        },
        url: { type: "string", description: "URL to download (for 'download')." },
        filename: { type: "string", description: "Relative target filename (for 'download')." },
        downloadId: { type: "number", description: "Download item ID (for cancel/open/show)." },
        query: { type: "string", description: "Search query for 'list'." },
        limit: { type: "number", minimum: 1, maximum: 100, description: "Max items for 'list' (default 20)." },
        timeoutMs: {
          type: "number",
          minimum: 500,
          maximum: 600000,
          description: "Max wait for 'wait' (default 60000)."
        }
      },
      required: ["action"]
    }
  },
  {
    name: "clipboard",
    category: "interaction",
    riskLevel: "sensitive",
    description:
      "Read or write the system clipboard as plain text (e.g. to paste into apps that block synthetic typing, or to read what a 'Copy' button copied).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["read", "write"], description: "Clipboard operation." },
        text: { type: "string", description: "Text to place on the clipboard (for 'write')." }
      },
      required: ["action"]
    }
  },
  {
    name: "history_search",
    category: "browser_data",
    riskLevel: "read",
    description: "Search Chrome browsing history by text and optional time window.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Search text (empty string returns recent items)." },
        maxResults: { type: "number", minimum: 1, maximum: 200, description: "Max results (default 30)." },
        startTime: { type: "number", description: "Epoch ms start filter." },
        endTime: { type: "number", description: "Epoch ms end filter." }
      },
      required: []
    }
  },
  {
    name: "bookmarks_manage",
    category: "browser_data",
    riskLevel: "write",
    description: "Search, list, create, or remove browser bookmarks.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["search", "list", "create", "remove"], description: "Bookmark operation." },
        query: { type: "string", description: "Search query (for 'search')." },
        parentId: { type: "string", description: "Parent folder ID (for 'list' or 'create')." },
        title: { type: "string", description: "Bookmark title (for 'create')." },
        url: { type: "string", description: "Bookmark URL (for 'create')." },
        id: { type: "string", description: "Bookmark ID (for 'remove')." }
      },
      required: ["action"]
    }
  },
  {
    name: "shortcuts_list",
    category: "shortcuts",
    riskLevel: "read",
    description: "List saved multi-step automation shortcuts and their schedules.",
    inputSchema: {
      type: "object",
      properties: {},
      required: []
    }
  },
  {
    name: "shortcuts_execute",
    category: "shortcuts",
    riskLevel: "write",
    description: "Run a saved shortcut by ID or name, optionally substituting template variables.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Shortcut ID." },
        name: { type: "string", description: "Shortcut name (if ID omitted)." },
        tabId: { type: "number", description: "Default tabId to run steps against." },
        variables: { type: "object", description: "Key-value pairs for {{var}} substitution." }
      },
      required: []
    }
  },
  {
    name: "shortcuts_save",
    category: "shortcuts",
    riskLevel: "write",
    description: "Create or update a reusable automation shortcut and optional alarm schedule.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Existing shortcut ID to update (omit to create)." },
        name: { type: "string", description: "Shortcut name." },
        description: { type: "string", description: "Optional description." },
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              tool: { type: "string" },
              args: { type: "object" },
              delayAfterMs: { type: "number" },
              continueOnError: { type: "boolean" }
            },
            required: ["tool", "args"]
          },
          description: "Ordered tool execution steps."
        },
        schedule: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            frequency: {
              type: "string",
              enum: ["interval", "once", "daily", "weekly", "monthly", "annually"]
            },
            intervalMinutes: { type: "number", minimum: 1 },
            runAt: { type: "string" },
            timeOfDay: { type: "string" },
            dayOfWeek: { type: "number", minimum: 0, maximum: 6 },
            dayOfMonth: { type: "number", minimum: 1, maximum: 31 },
            month: { type: "number", minimum: 1, maximum: 12 },
            tabId: { type: "number" }
          }
        }
      },
      required: ["name", "steps"]
    }
  },
  {
    name: "shortcuts_delete",
    category: "shortcuts",
    riskLevel: "write",
    description: "Delete a saved shortcut and clear any associated schedule alarm.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Shortcut ID to delete." }
      },
      required: ["id"]
    }
  },
  {
    name: "browser_batch",
    category: "interaction",
    riskLevel: "write",
    description:
      "Execute multiple browser tool actions sequentially in a single batch call (up to 50 actions), sharing tabId and optional inter-step delays.",
    inputSchema: {
      type: "object",
      properties: {
        actions: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: {
            type: "object",
            properties: {
              tool: { type: "string", description: "Tool name to invoke." },
              args: { type: "object", description: "Tool arguments." },
              delayAfterMs: { type: "number", minimum: 0, maximum: 10000 }
            },
            required: ["tool", "args"]
          },
          description: "Ordered list of tool invocations."
        },
        tabId: { type: "number", description: "Default tabId applied to batch actions." },
        stopOnError: { type: "boolean", description: "Stop batch on first failure (default true)." }
      },
      required: ["actions"]
    }
  },
  {
    name: "workflow_recorder",
    category: "shortcuts",
    riskLevel: "write",
    description:
      "Record real user browser clicks, typing, form changes, keys, and page navigations live, then compile and save them as a reusable shortcut.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["start", "stop", "status", "clear", "save_as_shortcut"],
          description: "Workflow recorder operation."
        },
        tabId: { type: "number", description: "Optional tabId to focus recording on (records across tabs if omitted)." },
        name: { type: "string", description: "Shortcut name when using 'save_as_shortcut'." },
        description: { type: "string", description: "Optional shortcut description." }
      },
      required: ["action"]
    }
  },
  {
    name: "wait_for",
    category: "interaction",
    riskLevel: "read",
    description:
      "Wait until a DOM selector, visible text, URL pattern, and/or network idle condition is met (reduces flaky fixed sleeps in SPAs).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        selector: { type: "string", description: "CSS selector to wait for (pierces open shadow roots)." },
        state: {
          type: "string",
          enum: ["visible", "attached", "hidden", "detached"],
          description: "Selector state to wait for (default 'visible')."
        },
        text: { type: "string", description: "Visible page text substring to wait for." },
        url: { type: "string", description: "URL substring or wildcard pattern (*foo*) to wait for." },
        networkIdle: {
          type: "boolean",
          description: "Wait until zero in-flight network requests remain for idleMs."
        },
        idleMs: {
          type: "number",
          minimum: 100,
          maximum: 10000,
          description: "Required quiet duration for networkIdle (default 500ms)."
        },
        timeoutMs: {
          type: "number",
          minimum: 200,
          maximum: 60000,
          description: "Maximum wait time in ms (default 15000)."
        },
        pollMs: {
          type: "number",
          minimum: 50,
          maximum: 2000,
          description: "Polling interval in ms (default 150)."
        }
      },
      required: []
    }
  },
  {
    name: "read_network_response",
    category: "diagnostics",
    riskLevel: "read",
    description:
      "Read captured HTTP response body (via CDP Network.getResponseBody) and redacted request/response headers by requestId or URL pattern.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        requestId: { type: "string", description: "Request ID shown in read_network_requests." },
        urlPattern: {
          type: "string",
          description: "Case-insensitive URL substring to pick the most recent matching request if requestId is omitted."
        },
        parseJson: {
          type: "boolean",
          description: "Pretty-print JSON responses when valid (default true)."
        },
        maxChars: {
          type: "number",
          minimum: 200,
          maximum: 200000,
          description: "Maximum response characters to return (default 20000)."
        }
      },
      required: []
    }
  },
  {
    name: "emulate_device",
    category: "navigation",
    riskLevel: "write",
    description:
      "Emulate mobile/tablet viewports (iphone_15, pixel_8, ipad_pro, desktop_hd), dark/light color scheme, reduced motion, geolocation, timezone, locale, or offline/3G/4G network conditions via CDP, or reset.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        action: {
          type: "string",
          enum: ["set", "reset"],
          description: "'set' applies overrides (default), 'reset' clears all device/network/media/geo emulation."
        },
        preset: {
          type: "string",
          enum: ["iphone_15", "pixel_8", "ipad_pro", "desktop_hd"],
          description: "Device viewport, DPR, touch, and user-agent preset."
        },
        width: { type: "number", minimum: 200, maximum: 3840, description: "Custom viewport width in CSS px." },
        height: { type: "number", minimum: 200, maximum: 2160, description: "Custom viewport height in CSS px." },
        deviceScaleFactor: { type: "number", minimum: 0.5, maximum: 4, description: "Device pixel ratio." },
        mobile: { type: "boolean", description: "Emulate mobile viewport & screen orientation." },
        touch: { type: "boolean", description: "Enable touch event emulation." },
        userAgent: { type: "string", description: "Custom User-Agent string." },
        colorScheme: {
          type: "string",
          enum: ["dark", "light", "no-preference"],
          description: "Emulate prefers-color-scheme CSS media feature."
        },
        reducedMotion: {
          type: "string",
          enum: ["reduce", "no-preference"],
          description: "Emulate prefers-reduced-motion CSS media feature."
        },
        geolocation: {
          type: "object",
          properties: {
            latitude: { type: "number" },
            longitude: { type: "number" },
            accuracy: { type: "number" }
          },
          required: ["latitude", "longitude"],
          description: "Mock GPS coordinates."
        },
        timezoneId: {
          type: "string",
          description:
            "IANA timezone ID (e.g., 'Europe/Istanbul'). Note: Chrome restricts CDP timezone overrides to trusted clients and returns a non-fatal warning on chrome.debugger extensions."
        },
        locale: {
          type: "string",
          description:
            "Locale / Accept-Language override (e.g., 'tr-TR'). Applied to HTTP Accept-Language headers; full ICU override depends on Chrome trusted-client policy."
        },
        network: {
          type: "string",
          enum: ["online", "offline", "slow_3g", "fast_3g", "4g"],
          description: "Network throttling profile."
        }
      },
      required: []
    }
  },
  {
    name: "network_intercept",
    category: "diagnostics",
    riskLevel: "sensitive",
    description:
      "Intercept HTTP requests on a tab via CDP Fetch to block ads/trackers, mock JSON/text responses, or inject/override request headers.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        action: {
          type: "string",
          enum: ["add_rule", "remove_rule", "list_rules", "clear_rules"],
          description: "Intercept rule management operation."
        },
        ruleId: { type: "string", description: "Rule ID (optional on add_rule, required on remove_rule)." },
        urlPattern: { type: "string", description: "URL substring or wildcard (*api/users*) to match." },
        method: { type: "string", description: "Optional HTTP method filter (GET, POST, ...)." },
        mode: {
          type: "string",
          enum: ["block", "mock", "modify_headers"],
          description: "Intercept behavior when matched."
        },
        status: { type: "number", minimum: 100, maximum: 599, description: "HTTP status code for 'mock' (default 200)." },
        body: { type: "string", description: "Response body text/JSON for 'mock' mode." },
        contentType: { type: "string", description: "Content-Type header for 'mock' (default application/json)." },
        headers: { type: "object", description: "Headers map for 'mock' response or 'modify_headers' request." }
      },
      required: ["action"]
    }
  },
  {
    name: "extract_table",
    category: "dom",
    riskLevel: "read",
    description:
      "Extract an HTML <table> or ARIA [role='table'|'grid'] into clean structured JSON headers and row objects without dumping the full DOM tree.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Target tab ID." },
        frameId: { type: "number", description: "Target frameId (default 0)." },
        ref: { type: "string", description: "Optional element ref of the table/grid." },
        selector: { type: "string", description: "Optional CSS selector for the table/grid (pierces shadow roots)." },
        index: { type: "number", minimum: 0, description: "Zero-based table index on page if ref/selector omitted (default 0)." },
        maxRows: { type: "number", minimum: 1, maximum: 1000, description: "Max rows to extract (default 100)." },
        includeLinks: { type: "boolean", description: "Include href links found in each row (default false)." }
      },
      required: []
    }
  }
];

const TOOL_MAP = new Map<string, ToolDefinition>(
  TOOL_DEFINITIONS.map((t) => [t.name, t])
);

export function getToolDefinition(name: string): ToolDefinition | undefined {
  return TOOL_MAP.get(name);
}

export interface ArgValidationResult {
  valid: boolean;
  error?: string;
}

function matchesJsonType(value: unknown, expected: string): boolean {
  if (expected === "array") return Array.isArray(value);
  if (expected === "object") {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  if (expected === "number" || expected === "integer") {
    return typeof value === "number" && Number.isFinite(value);
  }
  return typeof value === expected;
}

export function validateToolArgs(
  def: ToolDefinition,
  args: unknown
): ArgValidationResult {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return { valid: false, error: `Arguments for '${def.name}' must be a JSON object.` };
  }
  const obj = args as Record<string, unknown>;

  for (const reqKey of def.inputSchema.required) {
    if (obj[reqKey] === undefined || obj[reqKey] === null) {
      return {
        valid: false,
        error: `Missing required parameter '${reqKey}' for '${def.name}'.`
      };
    }
  }

  for (const [key, prop] of Object.entries(def.inputSchema.properties)) {
    const val = obj[key];
    if (val === undefined || val === null) continue;

    if (prop.type) {
      const types = Array.isArray(prop.type) ? prop.type : [prop.type];
      if (!types.some((t) => matchesJsonType(val, t))) {
        return {
          valid: false,
          error: `Parameter '${key}' for '${def.name}' must be of type ${types.join(" | ")}.`
        };
      }
    }

    if (prop.enum && !prop.enum.includes(String(val))) {
      return {
        valid: false,
        error: `Parameter '${key}' must be one of: ${prop.enum.join(", ")}.`
      };
    }

    if (typeof val === "number") {
      if (prop.minimum !== undefined && val < prop.minimum) {
        return { valid: false, error: `Parameter '${key}' must be >= ${prop.minimum}.` };
      }
      if (prop.maximum !== undefined && val > prop.maximum) {
        return { valid: false, error: `Parameter '${key}' must be <= ${prop.maximum}.` };
      }
    }

    if (Array.isArray(val)) {
      if (prop.minItems !== undefined && val.length < prop.minItems) {
        return { valid: false, error: `Parameter '${key}' must have at least ${prop.minItems} items.` };
      }
      if (prop.maxItems !== undefined && val.length > prop.maxItems) {
        return { valid: false, error: `Parameter '${key}' must have at most ${prop.maxItems} items.` };
      }
    }
  }

  return { valid: true };
}
