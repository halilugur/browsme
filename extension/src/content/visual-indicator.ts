export {};

declare global {
  interface Window {
    __browsmeIndicatorHost?: HTMLDivElement;
  }
}

(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const ACCENT_RGB = "0, 240, 255";
  const PILL_RGB = "9, 12, 16";

  let host: HTMLDivElement | null = null;
  let shadow: ShadowRoot | null = null;
  let glowEl: HTMLDivElement | null = null;
  let pillEl: HTMLDivElement | null = null;
  let staticPillEl: HTMLDivElement | null = null;
  let cursorLayer: HTMLDivElement | null = null;
  let cursorEl: HTMLDivElement | null = null;
  let cursorArrowEl: HTMLDivElement | null = null;
  let cursorRingEl: HTMLDivElement | null = null;
  let cursorLabelEl: HTMLDivElement | null = null;

  let active = false;
  let staticActive = false;
  let hiddenForCapture = false;
  let cursorMoved = false;
  let pillPosition: "top" | "bottom" = "top";
  let showGlow = true;
  let showBanner = false;
  let showCursor = true;
  let showLabels = true;
  let lastCursorPos: { x: number; y: number } | null = null;
  let currentLabel = "";
  let labelTimer: ReturnType<typeof setTimeout> | null = null;
  let safetyUnhideTimer: ReturnType<typeof setTimeout> | null = null;
  let staticHeartbeatTimer: ReturnType<typeof setInterval> | null = null;

  // Silent AudioContext prevents Chrome from aggressively throttling background tabs
  let silentAudioCtx: AudioContext | null = null;
  let silentAudioGestureBound = false;

  function hasUserActivation(): boolean {
    const nav = navigator as Navigator & {
      userActivation?: { hasBeenActive?: boolean };
    };
    return Boolean(nav.userActivation?.hasBeenActive);
  }

  function startSilentAudio(): void {
    try {
      if (!hasUserActivation()) {
        if (!silentAudioGestureBound) {
          silentAudioGestureBound = true;
          const onGesture = () => {
            silentAudioGestureBound = false;
            document.removeEventListener("pointerdown", onGesture, { capture: true });
            document.removeEventListener("keydown", onGesture, { capture: true });
            if (active) startSilentAudio();
          };
          document.addEventListener("pointerdown", onGesture, { capture: true });
          document.addEventListener("keydown", onGesture, { capture: true });
        }
        return;
      }

      if (!silentAudioCtx) {
        const Ctor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        silentAudioCtx = new Ctor();
        const gain = silentAudioCtx.createGain();
        gain.gain.value = 0;
        gain.connect(silentAudioCtx.destination);
        const src = silentAudioCtx.createConstantSource();
        src.connect(gain);
        src.start();
      }
      if (silentAudioCtx.state === "suspended") {
        silentAudioCtx.resume().catch(() => {});
      }
    } catch {
      // AudioContext unavailable
    }
  }

  function suspendSilentAudio(): void {
    try {
      if (silentAudioCtx && silentAudioCtx.state === "running") {
        silentAudioCtx.suspend().catch(() => {});
      }
    } catch {
      // Ignore
    }
  }

  // Tab favicon swap with full restoration
  const faviconState: {
    wanted: string | null;
    written: boolean;
    mark: string | null;
    siteLinks: Array<[HTMLLinkElement, string]>;
    siteHref: string | null;
    addedLink: HTMLLinkElement | null;
    blocked: boolean;
    leavingUntil: number;
    watchTimer: ReturnType<typeof setInterval> | null;
  } = {
    wanted: null,
    written: false,
    mark: null,
    siteLinks: [],
    siteHref: null,
    addedLink: null,
    blocked: false,
    leavingUntil: 0,
    watchTimer: null
  };

  const isIconLink = (el: Element): el is HTMLLinkElement =>
    el instanceof HTMLLinkElement &&
    Array.from(el.relList).every((r) => ["icon", "shortcut", "alternate"].includes(r.toLowerCase()));

  const getIconLinks = () =>
    Array.from(document.querySelectorAll('head > link[rel~="icon" i][href]:not([href=""])')).filter(
      isIconLink
    );

  const isMarkedLink = (el: HTMLLinkElement) => el.getAttribute("href") === faviconState.mark;

  function restoreFavicon(): void {
    if (faviconState.mark === null) return;
    for (const [link, orig] of faviconState.siteLinks) {
      if (isMarkedLink(link) && isIconLink(link)) {
        link.setAttribute("href", orig);
      }
    }
    const existing = getIconLinks();
    const fallbackHref =
      existing.filter((l) => !isMarkedLink(l)).at(-1)?.getAttribute("href") ??
      faviconState.siteHref ??
      new URL("/favicon.ico", location.href).href;

    for (const link of existing.filter(isMarkedLink)) {
      link.setAttribute("href", fallbackHref);
    }
    if (faviconState.addedLink && isMarkedLink(faviconState.addedLink)) {
      faviconState.addedLink.remove();
    }
    faviconState.written = false;
    faviconState.siteLinks = [];
    faviconState.addedLink = null;
  }

  function syncFavicon(): void {
    if (
      faviconState.wanted === null ||
      faviconState.blocked ||
      Date.now() < faviconState.leavingUntil
    ) {
      restoreFavicon();
      return;
    }
    if (faviconState.written) return;
    const mark = faviconState.wanted;
    faviconState.mark = mark;
    const links = getIconLinks();
    faviconState.siteLinks = links
      .filter((l) => !isMarkedLink(l))
      .map((l) => [l, l.getAttribute("href") || ""]);
    for (const [link, orig] of faviconState.siteLinks) {
      link.setAttribute("href", mark);
      faviconState.siteHref ??= orig;
    }
    if (links.length === 0) {
      faviconState.siteHref = null;
      const added = document.createElement("link");
      added.rel = "icon";
      added.setAttribute("href", mark);
      document.head?.appendChild(added);
      faviconState.addedLink = added;
    }
    faviconState.written = true;
  }

  function setWantedFavicon(iconUrl: string | null): void {
    faviconState.wanted = iconUrl;
    syncFavicon();
    if (faviconState.watchTimer) {
      clearInterval(faviconState.watchTimer);
      faviconState.watchTimer = null;
    }
    if (iconUrl !== null) {
      const deadline = Date.now() + 120_000;
      faviconState.watchTimer = setInterval(() => {
        if (!chrome.runtime?.id || faviconState.wanted === null || Date.now() > deadline) {
          if (faviconState.watchTimer) clearInterval(faviconState.watchTimer);
          faviconState.watchTimer = null;
          setWantedFavicon(null);
        }
      }, 1000);
    }
  }

  window.addEventListener("beforeunload", () => {
    faviconState.leavingUntil = Date.now() + 10_000;
    setWantedFavicon(null);
  });
  window.addEventListener("pagehide", () => setWantedFavicon(null));
  window.addEventListener("pageshow", () => {
    faviconState.leavingUntil = 0;
  });
  document.addEventListener("securitypolicyviolation", (e) => {
    if (faviconState.written && e.blockedURI === "data" && e.effectiveDirective === "img-src") {
      faviconState.blocked = true;
      syncFavicon();
    }
  });

  function ensureHost(): ShadowRoot {
    if (host && shadow) {
      const parent = document.body || document.documentElement;
      if (host.parentNode !== parent) parent.appendChild(host);
      return shadow;
    }

    host = document.createElement("div");
    host.id = "browsme-indicator-host";
    shadow = host.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial !important;
        display: contents !important;
      }
      @keyframes browsme-pulse {
        0%, 100% { opacity: 0.65; }
        50% { opacity: 1; }
      }
      @keyframes browsme-ring {
        from { opacity: 0.95; transform: scale(0.22); }
        to { opacity: 0; transform: scale(1); }
      }
      [data-unseen="true"] {
        opacity: 0 !important;
        transition: none !important;
        pointer-events: none !important;
      }
      [data-unseen="true"] * {
        animation-play-state: paused !important;
      }
      #browsme-glow {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483646;
        opacity: 0;
        transition: opacity 220ms ease-in-out;
      }
      #browsme-glow[data-visible="true"] {
        opacity: 1;
      }
      #browsme-glow-inner {
        position: absolute;
        inset: 0;
        box-shadow:
          inset 0 0 0 2.5px rgba(${ACCENT_RGB}, 0.95),
          inset 0 0 22px rgba(${ACCENT_RGB}, 0.6),
          inset 0 0 48px rgba(${ACCENT_RGB}, 0.28);
        animation: browsme-pulse 2.2s ease-in-out infinite;
      }
      #browsme-pill {
        position: fixed;
        top: 0;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483647;
        display: flex;
        align-items: center;
        gap: 8px;
        height: 40px;
        padding: 0 10px 0 14px;
        border-radius: 0 0 12px 12px;
        background: rgba(${PILL_RGB}, 0.95);
        color: #f8fafc;
        border: 1px solid rgba(${ACCENT_RGB}, 0.45);
        border-top: none;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28);
        font: 600 13px/18px system-ui, -apple-system, sans-serif;
        user-select: none;
        pointer-events: auto;
        white-space: nowrap;
      }
      #browsme-pill[data-at="bottom"] {
        top: auto;
        bottom: 0;
        border-radius: 12px 12px 0 0;
        border-top: 1px solid rgba(${ACCENT_RGB}, 0.45);
        border-bottom: none;
      }
      #browsme-pill-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: rgb(${ACCENT_RGB});
        box-shadow: 0 0 8px rgb(${ACCENT_RGB});
      }
      #browsme-pill-words::before {
        content: attr(data-words);
      }
      #browsme-pill button,
      #browsme-static-pill button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 26px;
        padding: 0 9px;
        border: 0;
        border-radius: 7px;
        background: rgba(255, 255, 255, 0.12);
        color: #f8fafc;
        font: 500 12px/16px system-ui, -apple-system, sans-serif;
        cursor: pointer;
      }
      #browsme-pill button:hover,
      #browsme-static-pill button:hover {
        background: rgba(255, 255, 255, 0.22);
      }
      #browsme-pill #browsme-stop-btn {
        background: #dc2626;
        color: #fff;
        font-weight: 600;
      }
      #browsme-pill #browsme-stop-btn:hover {
        background: #b91c1c;
      }
      #browsme-static-pill {
        position: fixed;
        bottom: 16px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2147483647;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 8px 6px 14px;
        border-radius: 12px;
        background: rgba(${PILL_RGB}, 0.94);
        color: #f8fafc;
        border: 1px solid rgba(${ACCENT_RGB}, 0.45);
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.28);
        font: 500 12px/16px system-ui, -apple-system, sans-serif;
        user-select: none;
        pointer-events: auto;
        white-space: nowrap;
      }
      #browsme-cursor-layer {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483647;
      }
      #browsme-cursor-layer[data-unseen="true"] {
        visibility: hidden !important;
      }
      #browsme-cursor {
        position: absolute;
        top: 0;
        left: 0;
        will-change: transform;
      }
      #browsme-cursor-arrow {
        position: relative;
        top: -2px;
        left: -3px;
        filter: drop-shadow(0 0 6px rgba(0, 240, 255, 0.7)) drop-shadow(0 2px 4px rgba(0, 0, 0, 0.45));
      }
      #browsme-cursor-label {
        position: absolute;
        top: 18px;
        left: 14px;
        height: 22px;
        max-width: 240px;
        padding: 3px 8px;
        border-radius: 4px 10px 10px 10px;
        background: #00F0FF;
        color: #041316;
        font: 600 12px/16px system-ui, sans-serif;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        box-shadow: 0 0 14px rgba(0, 240, 255, 0.45), 0 2px 8px rgba(0, 0, 0, 0.35);
        transition: opacity 180ms linear;
      }
      #browsme-cursor-label::before {
        content: attr(data-words);
      }
      #browsme-cursor-label:not([data-words]),
      #browsme-cursor-label[data-words=""],
      #browsme-cursor-label[data-spent="true"] {
        opacity: 0;
      }
      #browsme-cursor-ring {
        position: absolute;
        top: 0;
        left: 0;
      }
      #browsme-cursor-ring > div {
        position: absolute;
        top: -17px;
        left: -17px;
        width: 34px;
        height: 34px;
        border-radius: 50%;
        border: 3px solid rgb(${ACCENT_RGB});
        background: rgba(${ACCENT_RGB}, 0.25);
        animation: browsme-ring 600ms ease-out forwards;
      }
      @media (prefers-reduced-motion: reduce) {
        #browsme-glow-inner { animation: none; }
      }
    `;
    shadow.appendChild(style);
    window.__browsmeIndicatorHost = host;
    (document.body || document.documentElement).appendChild(host);
    return shadow;
  }

  function buildElements(): void {
    const root = ensureHost();
    if (!glowEl && showGlow) {
      glowEl = document.createElement("div");
      glowEl.id = "browsme-glow";
      const inner = document.createElement("div");
      inner.id = "browsme-glow-inner";
      glowEl.appendChild(inner);
      root.appendChild(glowEl);
    }
    if (!pillEl && showBanner) {
      pillEl = document.createElement("div");
      pillEl.id = "browsme-pill";
      pillEl.dataset.at = pillPosition;
      const dot = document.createElement("span");
      dot.id = "browsme-pill-dot";
      const words = document.createElement("span");
      words.id = "browsme-pill-words";
      words.dataset.words = "Browsme is active";

      const moveBtn = document.createElement("button");
      moveBtn.type = "button";
      moveBtn.textContent = "↕";
      moveBtn.title = "Move banner top/bottom";
      moveBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        pillPosition = pillPosition === "top" ? "bottom" : "top";
        if (pillEl) pillEl.dataset.at = pillPosition;
      });

      const stopBtn = document.createElement("button");
      stopBtn.type = "button";
      stopBtn.id = "browsme-stop-btn";
      stopBtn.textContent = "Stop";
      stopBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        chrome.runtime.sendMessage({ type: "STOP_AGENT" }).catch(() => {});
      });

      pillEl.append(dot, words, moveBtn, stopBtn);
      root.appendChild(pillEl);
    }
    if (!cursorLayer && showCursor) {
      cursorLayer = document.createElement("div");
      cursorLayer.id = "browsme-cursor-layer";
      cursorRingEl = document.createElement("div");
      cursorRingEl.id = "browsme-cursor-ring";
      cursorEl = document.createElement("div");
      cursorEl.id = "browsme-cursor";
      cursorArrowEl = document.createElement("div");
      cursorArrowEl.id = "browsme-cursor-arrow";

      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("width", "22");
      svg.setAttribute("height", "22");
      svg.setAttribute("viewBox", "0 0 18 18");
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", "M2.2 1.6 L15.4 7.9 L9.5 9.8 L7.2 15.8 Z");
      path.setAttribute("fill", "#00F0FF");
      path.setAttribute("stroke", "#041316");
      path.setAttribute("stroke-width", "1.5");
      path.setAttribute("stroke-linejoin", "round");
      svg.appendChild(path);
      cursorArrowEl.appendChild(svg);

      cursorLabelEl = document.createElement("div");
      cursorLabelEl.id = "browsme-cursor-label";

      cursorEl.append(cursorArrowEl, cursorLabelEl);
      cursorLayer.append(cursorRingEl, cursorEl);
      root.appendChild(cursorLayer);

      const startPos = lastCursorPos ?? {
        x: Math.round(window.innerWidth / 2),
        y: Math.round(window.innerHeight / 2)
      };
      lastCursorPos = startPos;
      globalThis.BrowsmeCursorMotion?.placeCursor(cursorEl, startPos);
    }
  }

  function dodgeBannerIfNear(x: number, y: number): void {
    if (!pillEl) return;
    const rect = pillEl.getBoundingClientRect();
    const hitsX = x >= rect.left - 8 && x <= rect.right + 8;
    const hitsY = y >= rect.top - 8 && y <= rect.bottom + 8;
    if (hitsX && hitsY) {
      pillPosition = pillPosition === "top" ? "bottom" : "top";
      pillEl.dataset.at = pillPosition;
    }
  }

  function applyVisibility(): void {
    const cap = hiddenForCapture ? "true" : "false";
    if (glowEl) {
      glowEl.dataset.visible = active && showGlow ? "true" : "false";
      glowEl.dataset.unseen = cap;
    }
    if (pillEl) {
      pillEl.style.display = active && showBanner ? "flex" : "none";
      pillEl.dataset.unseen = cap;
    }
    if (staticPillEl) {
      staticPillEl.style.display = staticActive && !active ? "flex" : "none";
      staticPillEl.dataset.unseen = cap;
    }
    if (cursorLayer) {
      cursorLayer.style.display = active && showCursor && cursorMoved ? "block" : "none";
      cursorLayer.dataset.unseen = cap;
    }
  }

  function triggerRipple(pos: { x: number; y: number }): void {
    if (!cursorRingEl || !showCursor || document.hidden) return;
    cursorRingEl.style.transform = `translate(${pos.x.toFixed(2)}px, ${pos.y.toFixed(2)}px)`;
    const ring = document.createElement("div");
    cursorRingEl.replaceChildren(ring);
    setTimeout(() => ring.remove(), 620);
  }

  function showIndicators(opts?: {
    showGlowBorder?: boolean;
    showStatusBanner?: boolean;
    showPhantomCursor?: boolean;
    showActionLabels?: boolean;
    bannerText?: string;
    tabIcon?: string | null;
  }): void {
    if (opts) {
      if (typeof opts.showGlowBorder === "boolean") showGlow = opts.showGlowBorder;
      if (typeof opts.showStatusBanner === "boolean") showBanner = opts.showStatusBanner;
      if (typeof opts.showPhantomCursor === "boolean") showCursor = opts.showPhantomCursor;
      if (typeof opts.showActionLabels === "boolean") showLabels = opts.showActionLabels;
      if (opts.tabIcon !== undefined) setWantedFavicon(opts.tabIcon);
    }
    if (!showBanner && pillEl) {
      pillEl.remove();
      pillEl = null;
    }
    active = true;
    hiddenForCapture = false;
    startSilentAudio();
    buildElements();
    if (pillEl && opts?.bannerText) {
      const words = pillEl.querySelector("#browsme-pill-words") as HTMLSpanElement | null;
      if (words) words.dataset.words = opts.bannerText;
    }
    applyVisibility();
  }

  function hideIndicators(): void {
    active = false;
    hiddenForCapture = false;
    cursorMoved = false;
    suspendSilentAudio();
    setWantedFavicon(null);
    if (labelTimer) {
      clearTimeout(labelTimer);
      labelTimer = null;
    }
    if (safetyUnhideTimer) {
      clearTimeout(safetyUnhideTimer);
      safetyUnhideTimer = null;
    }
    glowEl?.remove();
    pillEl?.remove();
    cursorLayer?.remove();
    glowEl = null;
    pillEl = null;
    cursorLayer = null;
    cursorEl = null;
    cursorArrowEl = null;
    cursorRingEl = null;
    cursorLabelEl = null;
    applyVisibility();
  }

  function showStaticIndicator(): void {
    staticActive = true;
    const root = ensureHost();
    if (!staticPillEl) {
      staticPillEl = document.createElement("div");
      staticPillEl.id = "browsme-static-pill";

      const dot = document.createElement("span");
      dot.id = "browsme-pill-dot";
      const label = document.createElement("span");
      label.textContent = "Browsme is active in this tab group";

      const goBtn = document.createElement("button");
      goBtn.type = "button";
      goBtn.textContent = "Go to tab";
      goBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        chrome.runtime.sendMessage({ type: "SWITCH_TO_MAIN_TAB" }).catch(() => {});
      });

      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.textContent = "×";
      dismissBtn.title = "Dismiss";
      dismissBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        chrome.runtime.sendMessage({ type: "DISMISS_STATIC_INDICATOR_FOR_GROUP" }).catch(() => {});
        hideStaticIndicator();
      });

      staticPillEl.append(dot, label, goBtn, dismissBtn);
      root.appendChild(staticPillEl);
    }

    if (staticHeartbeatTimer) clearInterval(staticHeartbeatTimer);
    staticHeartbeatTimer = setInterval(async () => {
      try {
        const res = await chrome.runtime.sendMessage({ type: "STATIC_INDICATOR_HEARTBEAT" });
        if (!res?.active) hideStaticIndicator();
      } catch {
        hideStaticIndicator();
      }
    }, 5000);

    applyVisibility();
  }

  function hideStaticIndicator(): void {
    staticActive = false;
    if (staticHeartbeatTimer) {
      clearInterval(staticHeartbeatTimer);
      staticHeartbeatTimer = null;
    }
    staticPillEl?.remove();
    staticPillEl = null;
    applyVisibility();
  }

  async function updateCursor(msg: {
    x: number;
    y: number;
    pressed?: boolean;
    label?: string;
  }): Promise<void> {
    if (!active) showIndicators();
    if (!cursorMoved) {
      cursorMoved = true;
      applyVisibility();
      if (cursorEl) {
        const startPos = lastCursorPos ?? {
          x: Math.round(window.innerWidth / 2),
          y: Math.round(window.innerHeight / 2)
        };
        globalThis.BrowsmeCursorMotion?.placeCursor(cursorEl, startPos);
      }
    }
    lastCursorPos = { x: msg.x, y: msg.y };
    dodgeBannerIfNear(msg.x, msg.y);
    if (!showCursor || !cursorEl || !cursorArrowEl) return;

    if (cursorLabelEl) {
      if (showLabels && msg.label) {
        currentLabel = msg.label;
        cursorLabelEl.dataset.words = currentLabel;
        cursorLabelEl.dataset.spent = "false";
        if (labelTimer) clearTimeout(labelTimer);
        labelTimer = setTimeout(() => {
          if (cursorLabelEl) cursorLabelEl.dataset.spent = "true";
        }, 1200);
      } else {
        cursorLabelEl.dataset.words = "";
      }
    }

    const motion = globalThis.BrowsmeCursorMotion;
    if (motion && !document.hidden) {
      await motion.moveCursor(cursorEl, { x: msg.x, y: msg.y }, undefined, [
        motion.lean(cursorArrowEl)
      ]);
    } else {
      cursorEl.style.transform = `translate(${msg.x}px, ${msg.y}px)`;
    }

    if (msg.pressed) {
      triggerRipple({ x: msg.x, y: msg.y });
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "SHOW_AGENT_INDICATORS") {
      showIndicators(msg.options);
      sendResponse({ success: true });
      return false;
    }
    if (msg.type === "UPDATE_TAB_ICON") {
      if (active) setWantedFavicon(msg.tabIcon ?? null);
      sendResponse({ success: true });
      return false;
    }
    if (msg.type === "HIDE_AGENT_INDICATORS") {
      hideIndicators();
      sendResponse({ success: true });
      return false;
    }
    if (msg.type === "SHOW_STATIC_INDICATOR") {
      showStaticIndicator();
      sendResponse({ success: true });
      return false;
    }
    if (msg.type === "HIDE_STATIC_INDICATOR") {
      hideStaticIndicator();
      sendResponse({ success: true });
      return false;
    }
    if (msg.type === "HIDE_FOR_TOOL_USE") {
      if (msg.at && typeof msg.at.x === "number" && typeof msg.at.y === "number") {
        dodgeBannerIfNear(msg.at.x, msg.at.y);
      }
      hiddenForCapture = true;
      if (safetyUnhideTimer) clearTimeout(safetyUnhideTimer);
      safetyUnhideTimer = setTimeout(() => {
        hiddenForCapture = false;
        applyVisibility();
      }, 5000);
      applyVisibility();
      sendResponse({ success: true });
      return false;
    }
    if (msg.type === "SHOW_AFTER_TOOL_USE") {
      if (safetyUnhideTimer) {
        clearTimeout(safetyUnhideTimer);
        safetyUnhideTimer = null;
      }
      hiddenForCapture = false;
      applyVisibility();
      sendResponse({ success: true });
      return false;
    }
    if (msg.type === "DODGE_BANNER_FOR_POINTER") {
      if (msg.at && typeof msg.at.x === "number" && typeof msg.at.y === "number") {
        dodgeBannerIfNear(msg.at.x, msg.at.y);
      }
      sendResponse({ success: true });
      return false;
    }
    if (msg.type === "UPDATE_PHANTOM_CURSOR") {
      updateCursor(msg)
        .then(() => sendResponse({ success: true }))
        .catch(() => sendResponse({ success: false }));
      return true;
    }
    return false;
  });
})();
