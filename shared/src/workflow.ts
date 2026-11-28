import type { RecordedWorkflowEvent, ShortcutStep } from "./types.js";

function sameTarget(a: RecordedWorkflowEvent, b: RecordedWorkflowEvent): boolean {
  if (a.ref && b.ref) return a.ref === b.ref;
  if (a.selector && b.selector) return a.selector === b.selector;
  return false;
}

export function compileRecordedEventsToSteps(
  events: RecordedWorkflowEvent[]
): ShortcutStep[] {
  const merged: RecordedWorkflowEvent[] = [];

  for (const ev of events) {
    const prev = merged[merged.length - 1];
    if (ev.kind === "input" && prev) {
      if (prev.kind === "input" && sameTarget(prev, ev)) {
        // Merge consecutive typing into the same field
        merged[merged.length - 1] = { ...ev, value: ev.value };
        continue;
      }
      if (prev.kind === "click" && sameTarget(prev, ev)) {
        // Drop redundant focus click immediately preceding typing on the same element
        merged.pop();
      }
    }
    if (ev.kind === "navigate" && prev?.kind === "navigate" && prev.url === ev.url) {
      continue;
    }
    merged.push(ev);
  }

  return merged.map((ev, idx) => {
    const id = `step_${idx + 1}`;
    const maskedValue = ev.isPassword ? "{{password}}" : ev.value;

    if (ev.kind === "navigate") {
      return {
        id,
        tool: "navigate",
        args: { url: ev.url || "" }
      };
    }

    if (ev.kind === "input" || ev.kind === "select") {
      if (ev.ref) {
        return {
          id,
          tool: "form_input",
          args: {
            ref: ev.ref,
            value: maskedValue ?? ""
          }
        };
      }
      if (ev.selector) {
        const valJson = JSON.stringify(maskedValue ?? "");
        const selJson = JSON.stringify(ev.selector);
        return {
          id,
          tool: "javascript_tool",
          args: {
            action: "javascript_exec",
            text: `(() => { const el = document.querySelector(${selJson}); if (!el) throw new Error('Element not found'); el.focus(); el.value = ${valJson}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`
          }
        };
      }
      return {
        id,
        tool: "computer",
        args: {
          action: "type",
          text: String(maskedValue ?? "")
        }
      };
    }

    if (ev.kind === "key") {
      return {
        id,
        tool: "computer",
        args: {
          action: "key",
          text: ev.key || "Enter"
        }
      };
    }

    // click
    if (ev.ref) {
      return {
        id,
        tool: "computer",
        args: {
          action: "left_click",
          ref: ev.ref
        }
      };
    }
    return {
      id,
      tool: "computer",
      args: {
        action: "left_click",
        coordinate: ev.coordinate ?? [0, 0]
      }
    };
  });
}
