import type { ToolResult } from "@browsme/shared";
import {
  abortClickInterception,
  finishClickInterception,
  startClickInterception
} from "../foregroundGuard.js";
import type { ToolContext } from "./context.js";

const FILE_CHOOSER_HINT =
  "A native file picker was opened by the page and suppressed (it would steal window focus). Use file_upload with the file input's ref/selector to attach files.";

async function resolveTargetCoordinate(
  tabId: number,
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<[number, number]> {
  const space = args.coordinate_space === "screenshot" ? "screenshot" : "viewport";
  if (Array.isArray(args.coordinate) && args.coordinate.length === 2) {
    return ctx.cdp.resolveCoordinate(
      tabId,
      [Number(args.coordinate[0]), Number(args.coordinate[1])],
      space
    );
  }
  if (typeof args.ref === "string" && args.ref.trim()) {
    const frameId = typeof args.frameId === "number" ? args.frameId : 0;
    const pos = await ctx.tabs.resolveElementCoordinate(tabId, args.ref.trim(), frameId);
    return [pos.x, pos.y];
  }
  throw new Error("Either 'coordinate' [x, y] or 'ref' is required for this action.");
}

async function captureAndStore(
  tabId: number,
  ctx: ToolContext,
  options: {
    scale?: number;
    clip?: { x: number; y: number; width: number; height: number };
    fullPage?: boolean;
    actionDesc?: string;
    actionType?: string;
    coordinate?: [number, number];
  }
): Promise<ToolResult> {
  await ctx.indicators.hideForCapture(tabId);
  try {
    const shot = await ctx.cdp.captureScreenshot(tabId, {
      scale: options.scale,
      clip: options.clip,
      fullPage: options.fullPage
    });
    const saved = ctx.images.save({
      base64: shot.base64,
      format: shot.format,
      width: shot.width,
      height: shot.height,
      viewportWidth: shot.viewportWidth,
      viewportHeight: shot.viewportHeight,
      scale: shot.scale,
      tabId
    });

    if (ctx.gifRecorder.isRecordingForTab(tabId)) {
      ctx.gifRecorder.addFrame(
        {
          base64: shot.base64,
          format: shot.format,
          viewportWidth: shot.viewportWidth,
          viewportHeight: shot.viewportHeight
        },
        options.actionType
          ? {
              type: options.actionType,
              coordinate: options.coordinate,
              description: options.actionDesc
            }
          : undefined
      );
    }

    return {
      success: true,
      imageId: saved.id,
      output: `Captured ${shot.width}x${shot.height} ${shot.format.toUpperCase()} (viewport ${shot.viewportWidth}x${shot.viewportHeight}, scale ${shot.scale.toFixed(2)}, imageId: ${saved.id}).`,
      data: {
        imageId: saved.id,
        width: shot.width,
        height: shot.height,
        viewportWidth: shot.viewportWidth,
        viewportHeight: shot.viewportHeight,
        scale: shot.scale,
        format: shot.format
      },
      images: [
        {
          type: "image",
          data: shot.base64,
          mimeType: `image/${shot.format}`,
          width: shot.width,
          height: shot.height
        }
      ]
    };
  } finally {
    await ctx.indicators.showAfterCapture(tabId);
  }
}

export async function handleComputer(
  args: Record<string, unknown>,
  ctx: ToolContext
): Promise<ToolResult> {
  const action = String(args.action || "");
  const settings = ctx.permissions.getSettings();
  const tab = await ctx.tabs.resolveTabId(
    typeof args.tabId === "number" ? args.tabId : undefined,
    settings
  );
  const tabId = tab.id!;
  const space = args.coordinate_space === "screenshot" ? "screenshot" : "viewport";

  if (action === "cursor_position") {
    const pos = ctx.cdp.getCursorPosition(tabId);
    return {
      success: true,
      output: `Cursor position: (${pos[0]}, ${pos[1]})`,
      data: { x: pos[0], y: pos[1], coordinate: pos }
    };
  }

  if (action === "wait") {
    const seconds = Math.max(0, Math.min(30, Number(args.duration ?? 1)));
    const ms = Math.round(seconds * 1000);
    await new Promise<void>((resolve, reject) => {
      if (ctx.signal.aborted) return reject(new Error("Aborted"));
      const timer = setTimeout(() => {
        ctx.signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error("Aborted"));
      };
      ctx.signal.addEventListener("abort", onAbort, { once: true });
    });
    return { success: true, output: `Waited ${seconds}s.` };
  }

  if (action === "screenshot") {
    let clip: { x: number; y: number; width: number; height: number } | undefined;
    if (typeof args.ref === "string" && args.ref.trim()) {
      const frameId = typeof args.frameId === "number" ? args.frameId : 0;
      const pos = await ctx.tabs.resolveElementCoordinate(tabId, args.ref.trim(), frameId);
      clip = {
        x: Math.max(0, Math.round(pos.x - pos.width / 2)),
        y: Math.max(0, Math.round(pos.y - pos.height / 2)),
        width: Math.max(1, Math.round(pos.width)),
        height: Math.max(1, Math.round(pos.height))
      };
    }
    return captureAndStore(tabId, ctx, {
      scale: typeof args.scale === "number" ? args.scale : 1,
      clip,
      fullPage: Boolean(args.fullPage) && !clip,
      actionType: "screenshot",
      actionDesc: clip ? `Screenshot ${args.ref}` : args.fullPage ? "Full Page Screenshot" : "Screenshot"
    });
  }

  if (action === "zoom") {
    const region = args.region;
    if (!Array.isArray(region) || region.length !== 4) {
      return {
        success: false,
        error: "'region' [x0, y0, x1, y1] is required for zoom.",
        errorCode: "invalid_arguments"
      };
    }
    const [rx0, ry0, rx1, ry1] = region.map(Number) as [number, number, number, number];
    const [x0, y0] = ctx.cdp.resolveCoordinate(tabId, [rx0, ry0], space);
    const [x1, y1] = ctx.cdp.resolveCoordinate(tabId, [rx1, ry1], space);
    const width = Math.max(1, x1 - x0);
    const height = Math.max(1, y1 - y0);
    return captureAndStore(tabId, ctx, {
      scale: typeof args.scale === "number" ? args.scale : 1,
      clip: { x: x0, y: y0, width, height },
      actionType: "zoom",
      actionDesc: `Zoom [${x0},${y0}..${x1},${y1}]`
    });
  }

  if (action === "scroll_to") {
    if (typeof args.ref !== "string" || !args.ref.trim()) {
      return {
        success: false,
        error: "'ref' is required for scroll_to.",
        errorCode: "invalid_arguments"
      };
    }
    const frameId = typeof args.frameId === "number" ? args.frameId : 0;
    const pos = await ctx.tabs.resolveElementCoordinate(tabId, args.ref.trim(), frameId);
    await ctx.indicators.moveCursor(tabId, pos.x, pos.y, { label: `Scroll to ${args.ref}` });
    return {
      success: true,
      output: `Scrolled '${args.ref}' into view at (${pos.x}, ${pos.y}).`,
      data: { x: pos.x, y: pos.y }
    };
  }

  if (
    action === "left_click" ||
    action === "right_click" ||
    action === "middle_click" ||
    action === "double_click" ||
    action === "triple_click" ||
    action === "left_mouse_down" ||
    action === "left_mouse_up" ||
    action === "mouse_move" ||
    action === "hover"
  ) {
    const [x, y] = await resolveTargetCoordinate(tabId, args, ctx);
    const frameId = typeof args.frameId === "number" ? args.frameId : 0;
    const modifiers = typeof args.modifiers === "string" ? args.modifiers : undefined;
    const isMoveOnly = action === "hover" || action === "mouse_move";

    if (
      frameId === 0 &&
      (action === "left_click" || action === "double_click" || action === "triple_click")
    ) {
      const selCheck = await ctx.cdp
        .evaluate(
          tabId,
          `(() => { const el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)}); const s = el && el.closest('select'); return s ? 'select' : ''; })()`
        )
        .catch(() => ({ value: "" }));
      if (selCheck.value === "select") {
        return {
          success: false,
          errorCode: "invalid_arguments",
          error:
            "Clicking a native <select> opens an OS popup that steals window focus. Use form_input with the select's ref and the option value/text instead."
        };
      }
    }

    await ctx.indicators.moveCursor(tabId, x, y, {
      pressed: !isMoveOnly,
      label: action.replace(/_/g, " ")
    });
    await ctx.indicators.dodgeForPointer(tabId, { x, y });

    const shouldInterceptPopups =
      action === "left_click" ||
      action === "double_click" ||
      action === "middle_click";
    const intercept = shouldInterceptPopups ? await startClickInterception(tabId) : null;
    let openedTabs: Awaited<ReturnType<typeof finishClickInterception>> = [];

    let fileChooserBlocked = false;
    try {
      if (isMoveOnly) {
        await ctx.cdp.move(tabId, x, y);
      } else if (action === "left_mouse_down") {
        await ctx.cdp.mouseDown(tabId, x, y, { button: "left", modifiers });
      } else if (action === "left_mouse_up") {
        const guarded = await ctx.cdp.withFileChooserGuard(tabId, () =>
          ctx.cdp.mouseUp(tabId, x, y, { button: "left", modifiers })
        );
        fileChooserBlocked = Boolean(guarded.fileChooser);
      } else {
        if (action === "right_click") {
          await ctx.cdp
            .evaluate(
              tabId,
              "(() => { const h = (e) => e.preventDefault(); window.addEventListener('contextmenu', h, { once: true }); setTimeout(() => window.removeEventListener('contextmenu', h), 1500); return true; })()"
            )
            .catch(() => {});
        }
        const button =
          action === "right_click"
            ? "right"
            : action === "middle_click"
              ? "middle"
              : "left";
        const clickCount =
          action === "double_click" ? 2 : action === "triple_click" ? 3 : 1;
        const guarded = await ctx.cdp.withFileChooserGuard(tabId, () =>
          ctx.cdp.click(tabId, x, y, { button, clickCount, modifiers })
        );
        fileChooserBlocked = Boolean(guarded.fileChooser);
      }
      if (intercept) {
        openedTabs = await finishClickInterception(intercept, settings, ctx.tabs);
      }
    } catch (err) {
      await abortClickInterception(intercept);
      throw err;
    }

    if (ctx.gifRecorder.isRecordingForTab(tabId)) {
      const shot = await ctx.cdp.captureScreenshot(tabId, { scale: 0.75 });
      ctx.gifRecorder.addFrame(
        {
          base64: shot.base64,
          format: shot.format,
          viewportWidth: shot.viewportWidth,
          viewportHeight: shot.viewportHeight
        },
        { type: action, coordinate: [x, y], description: `${action} (${x}, ${y})` }
      );
    }

    const popupSuffix =
      openedTabs.length > 0
        ? ` Opened ${openedTabs.length} new tab(s): ${openedTabs.map((t) => `[${t.id}] ${t.url}`).join(", ")}.`
        : "";
    const chooserSuffix = fileChooserBlocked ? ` ${FILE_CHOOSER_HINT}` : "";

    return {
      success: true,
      output: `${action} executed at (${x}, ${y}).${popupSuffix}${chooserSuffix}`,
      data: {
        action,
        x,
        y,
        ...(openedTabs.length > 0 ? { openedTabs } : {}),
        ...(fileChooserBlocked ? { fileChooserBlocked: true } : {})
      }
    };
  }

  if (action === "left_click_drag") {
    if (
      !Array.isArray(args.start_coordinate) ||
      args.start_coordinate.length !== 2 ||
      !Array.isArray(args.coordinate) ||
      args.coordinate.length !== 2
    ) {
      return {
        success: false,
        error: "Both 'start_coordinate' and 'coordinate' [x, y] are required for left_click_drag.",
        errorCode: "invalid_arguments"
      };
    }
    const [sx, sy] = ctx.cdp.resolveCoordinate(
      tabId,
      [Number(args.start_coordinate[0]), Number(args.start_coordinate[1])],
      space
    );
    const [ex, ey] = ctx.cdp.resolveCoordinate(
      tabId,
      [Number(args.coordinate[0]), Number(args.coordinate[1])],
      space
    );
    const modifiers = typeof args.modifiers === "string" ? args.modifiers : undefined;

    await ctx.indicators.moveCursor(tabId, sx, sy, { pressed: true, label: "Drag" });
    await ctx.indicators.dodgeForPointer(tabId, { x: sx, y: sy });
    await ctx.cdp.drag(tabId, sx, sy, ex, ey, modifiers);
    await ctx.indicators.moveCursor(tabId, ex, ey, { pressed: true, label: "Drop" });

    if (ctx.gifRecorder.isRecordingForTab(tabId)) {
      const shot = await ctx.cdp.captureScreenshot(tabId, { scale: 0.75 });
      ctx.gifRecorder.addFrame(
        {
          base64: shot.base64,
          format: shot.format,
          viewportWidth: shot.viewportWidth,
          viewportHeight: shot.viewportHeight
        },
        {
          type: "left_click_drag",
          start_coordinate: [sx, sy],
          coordinate: [ex, ey],
          description: `Drag (${sx},${sy}) → (${ex},${ey})`
        }
      );
    }

    return {
      success: true,
      output: `Dragged from (${sx}, ${sy}) to (${ex}, ${ey}).`,
      data: { start: [sx, sy], end: [ex, ey] }
    };
  }

  if (action === "scroll") {
    const [x, y] = Array.isArray(args.coordinate)
      ? ctx.cdp.resolveCoordinate(
          tabId,
          [Number(args.coordinate[0]), Number(args.coordinate[1])],
          space
        )
      : [400, 400];
    const dir = String(args.scroll_direction || "down") as
      | "up"
      | "down"
      | "left"
      | "right";
    const amount = typeof args.scroll_amount === "number" ? args.scroll_amount : 3;

    await ctx.indicators.moveCursor(tabId, x, y, { label: `Scroll ${dir}` });
    await ctx.cdp.scroll(tabId, x, y, dir, amount);
    return {
      success: true,
      output: `Scrolled ${dir} (${amount} ticks) at (${x}, ${y}).`,
      data: { direction: dir, amount, x, y }
    };
  }

  if (action === "type") {
    const text = typeof args.text === "string" ? args.text : "";
    if (!text) {
      return {
        success: false,
        error: "'text' is required for type action.",
        errorCode: "invalid_arguments"
      };
    }
    await ctx.cdp.typeText(tabId, text);
    return {
      success: true,
      output: `Typed ${text.length} character(s).`
    };
  }

  if (action === "key") {
    const text = typeof args.text === "string" ? args.text : "";
    if (!text.trim()) {
      return {
        success: false,
        error: "'text' is required for key action.",
        errorCode: "invalid_arguments"
      };
    }
    const repeat = typeof args.repeat === "number" ? args.repeat : 1;
    const guarded = await ctx.cdp.withFileChooserGuard(tabId, () =>
      ctx.cdp.pressKeys(tabId, text, repeat)
    );
    return {
      success: true,
      output: `Pressed key sequence '${text}'${repeat > 1 ? ` x${repeat}` : ""}.${guarded.fileChooser ? ` ${FILE_CHOOSER_HINT}` : ""}`,
      ...(guarded.fileChooser ? { data: { fileChooserBlocked: true } } : {})
    };
  }

  if (action === "hold_key") {
    const text = typeof args.text === "string" ? args.text : "";
    if (!text.trim()) {
      return {
        success: false,
        error: "'text' is required for hold_key action.",
        errorCode: "invalid_arguments"
      };
    }
    const duration = typeof args.duration === "number" ? args.duration : 0.5;
    await ctx.cdp.holdKey(tabId, text, duration, ctx.signal);
    return {
      success: true,
      output: `Held key '${text}' for ${duration}s.`
    };
  }

  return {
    success: false,
    error: `Unknown computer action '${action}'.`,
    errorCode: "invalid_arguments"
  };
}
