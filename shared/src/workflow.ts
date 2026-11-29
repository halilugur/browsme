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
      // Refs (ref_N) only live as long as the recorded page; a saved shortcut is
      // replayed on a fresh page load, so a CSS selector is the durable target.
      if (ev.selector) {
        const valJson = JSON.stringify(maskedValue ?? "");
        const selJson = JSON.stringify(ev.selector);
        const assign =
          typeof maskedValue === "boolean"
            ? `if (el.checked !== ${valJson}) el.click();`
            : `const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set; if (setter) setter.call(el, ${valJson}); else el.value = ${valJson}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));`;
        return {
          id,
          tool: "javascript_tool",
          args: {
            action: "javascript_exec",
            text: `(() => { const el = document.querySelector(${selJson}); if (!el) throw new Error('Element not found: ' + ${selJson}); el.focus(); ${assign} return true; })()`
          }
        };
      }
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

    // click: replay by coordinate (refs are stale after reload); fall back to ref
    // only when no coordinate was captured.
    if (!ev.coordinate && ev.ref) {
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
