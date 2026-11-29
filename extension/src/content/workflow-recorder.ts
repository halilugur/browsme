import { t } from "../ui/i18n.js";

(() => {
  let recording = false;
  let stepCount = 0;
  let pillHost: HTMLDivElement | null = null;
  let countSpan: HTMLSpanElement | null = null;
  const inputTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

  function cssPath(el: Element): string {
    if (el.id) {
      return `#${CSS.escape(el.id)}`;
    }
    const testId = el.getAttribute("data-testid") || el.getAttribute("data-test");
    if (testId) {
      return `[data-testid="${CSS.escape(testId)}"]`;
    }
    const name = el.getAttribute("name");
    if (name) {
      return `${el.tagName.toLowerCase()}[name="${CSS.escape(name)}"]`;
    }
    const parts: string[] = [];
    let cur: Element | null = el;
    let depth = 0;
    while (cur && cur.nodeType === Node.ELEMENT_NODE && cur !== document.body && depth < 4) {
      let seg = cur.tagName.toLowerCase();
      const parent: Element | null = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName);
        if (sameTag.length > 1) {
          seg += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
        }
      }
      parts.unshift(seg);
      cur = parent;
      depth++;
    }
    return parts.join(" > ") || el.tagName.toLowerCase();
  }

  function getRefForElement(el: Element): string | undefined {
    const rev = (window as unknown as { __browsmeElementReverseMap?: WeakMap<Element, string> })
      .__browsmeElementReverseMap;
    return rev?.get(el);
  }

  function getLabel(el: Element): string {
    return (
      el.getAttribute("aria-label") ||
      el.getAttribute("placeholder") ||
      el.getAttribute("title") ||
      (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60)
    );
  }

  function isPasswordElement(el: Element): boolean {
    const tag = el.tagName.toLowerCase();
    if (tag === "input") {
      const type = (el as HTMLInputElement).type.toLowerCase();
      if (type === "password") return true;
    }
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    return ac.includes("password") || ac.includes("one-time-code");
  }

  function isFromOwnUi(target: EventTarget | null): boolean {
    return Boolean(pillHost && target instanceof Node && (target === pillHost || pillHost.contains(target)));
  }

  function emitEvent(event: Record<string, unknown>): void {
    if (!recording) return;
    chrome.runtime
      .sendMessage({
        type: "WORKFLOW_EVENT",
        event
      })
      .catch(() => {});
  }

  function onClick(e: MouseEvent): void {
    if (!recording || !e.isTrusted || isFromOwnUi(e.target)) return;
    const target = e.target as Element | null;
    if (!target || !(target instanceof Element)) return;
    const interactive =
      target.closest("a, button, input, select, textarea, [role='button'], [role='link']") ||
      target;
    emitEvent({
      kind: "click",
      url: location.href,
      coordinate: [Math.round(e.clientX), Math.round(e.clientY)],
      ref: getRefForElement(interactive),
      selector: cssPath(interactive),
      label: getLabel(interactive),
      tagName: interactive.tagName.toLowerCase()
    });
  }

  function onInput(e: Event): void {
    if (!recording || !e.isTrusted || isFromOwnUi(e.target)) return;
    const el = e.target as Element | null;
    if (!el || !(el instanceof Element)) return;
    const tag = el.tagName.toLowerCase();
    if (tag === "select") return;
    if (tag === "input") {
      const type = (el as HTMLInputElement).type.toLowerCase();
      if (type === "checkbox" || type === "radio") return;
    }

    if (tag === "input" && (el as HTMLInputElement).type.toLowerCase() === "file") return;
    const prev = inputTimers.get(el);
    if (prev) clearTimeout(prev);

    const timer = setTimeout(() => {
      const isPass = isPasswordElement(el);
      const val =
        tag === "input" || tag === "textarea"
          ? (el as HTMLInputElement | HTMLTextAreaElement).value
          : (el as HTMLElement).innerText || "";
      emitEvent({
        kind: "input",
        url: location.href,
        ref: getRefForElement(el),
        selector: cssPath(el),
        label: getLabel(el),
        tagName: tag,
        value: isPass ? "" : val,
        isPassword: isPass
      });
    }, 350);
    inputTimers.set(el, timer);
  }

  function onChange(e: Event): void {
    if (!recording || !e.isTrusted || isFromOwnUi(e.target)) return;
    const el = e.target as Element | null;
    if (!el || !(el instanceof Element)) return;
    const tag = el.tagName.toLowerCase();

    if (tag === "select") {
      emitEvent({
        kind: "select",
        url: location.href,
        ref: getRefForElement(el),
        selector: cssPath(el),
        label: getLabel(el),
        tagName: tag,
        value: (el as HTMLSelectElement).value
      });
    } else if (tag === "input") {
      const inp = el as HTMLInputElement;
      const type = inp.type.toLowerCase();
      if (type === "file") {
        emitEvent({
          kind: "upload",
          url: location.href,
          ref: getRefForElement(el),
          selector: cssPath(el),
          label: getLabel(el),
          tagName: tag,
          fileCount: inp.files?.length ?? 0
        });
        return;
      }
      if (type === "checkbox" || type === "radio") {
        emitEvent({
          kind: "input",
          url: location.href,
          ref: getRefForElement(el),
          selector: cssPath(el),
          label: getLabel(el),
          tagName: tag,
          value: inp.checked
        });
      }
    }
  }

  let scrollTimer: ReturnType<typeof setTimeout> | null = null;
  function onScroll(e: Event): void {
    if (!recording || !e.isTrusted) return;
    if (e.target !== document && e.target !== document.documentElement) return;
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      emitEvent({
        kind: "scroll",
        url: location.href,
        scrollPosition: [Math.round(window.scrollX), Math.round(window.scrollY)]
      });
    }, 400);
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!recording || !e.isTrusted || isFromOwnUi(e.target)) return;
    if (e.key === "Enter" || e.key === "Escape" || e.key === "Tab") {
      emitEvent({
        kind: "key",
        url: location.href,
        key: e.key
      });
    }
  }

  function showPill(): void {
    if (pillHost) {
      updatePillCount();
      return;
    }
    pillHost = document.createElement("div");
    pillHost.id = "browsme-recorder-pill-host";
    const root = pillHost.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial !important; }
      #rec-pill {
        position: fixed;
        bottom: 18px;
        right: 18px;
        z-index: 2147483647;
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 8px 12px;
        border-radius: 999px;
        background: #0f172a;
        color: #f8fafc;
        border: 1px solid rgba(239, 68, 68, 0.7);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
        font: 600 12px/16px system-ui, -apple-system, sans-serif;
        user-select: none;
      }
      @keyframes rec-blink {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.35; }
      }
      #rec-dot {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: #ef4444;
        animation: rec-blink 1.2s ease-in-out infinite;
      }
      button {
        border: 0;
        border-radius: 999px;
        padding: 4px 10px;
        background: #dc2626;
        color: #fff;
        font: 600 11px/14px system-ui, sans-serif;
        cursor: pointer;
      }
      button:hover { background: #b91c1c; }
    `;

    const box = document.createElement("div");
    box.id = "rec-pill";
    const dot = document.createElement("span");
    dot.id = "rec-dot";
    countSpan = document.createElement("span");
    updatePillCount();

    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.textContent = t("Stop");
    stopBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      chrome.runtime.sendMessage({ type: "WORKFLOW_STOP" }).catch(() => {});
    });

    box.append(dot, countSpan, stopBtn);
    root.append(style, box);
    (document.body || document.documentElement).appendChild(pillHost);
  }

  function updatePillCount(): void {
    if (countSpan) {
      countSpan.textContent = t("Recording • {n} step(s)", { n: stepCount }).replace("step(s)", stepCount === 1 ? "step" : "steps");
    }
  }

  function hidePill(): void {
    pillHost?.remove();
    pillHost = null;
    countSpan = null;
  }

  function startRecording(count = 0): void {
    stepCount = count;
    if (!recording) {
      recording = true;
      document.addEventListener("click", onClick, true);
      document.addEventListener("input", onInput, true);
      document.addEventListener("change", onChange, true);
      document.addEventListener("keydown", onKeyDown, true);
      document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    }
    showPill();
  }

  function stopRecording(): void {
    if (recording) {
      recording = false;
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("change", onChange, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("scroll", onScroll, { capture: true });
    }
    hidePill();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;
    if (msg.type === "WORKFLOW_RECORDER_START") {
      startRecording(typeof msg.count === "number" ? msg.count : 0);
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "WORKFLOW_RECORDER_STOP") {
      stopRecording();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "WORKFLOW_RECORDER_UPDATE_COUNT") {
      stepCount = typeof msg.count === "number" ? msg.count : stepCount;
      updatePillCount();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
})();
