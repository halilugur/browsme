export {};

interface FindNodeMeta {
  visible: boolean;
  inViewport: boolean;
  disabled: boolean;
  texts: {
    aria?: string;
    label?: string;
    placeholder?: string;
    title?: string;
    alt?: string;
    value?: string;
    text?: string;
    container?: string;
    ids?: string;
    describedby?: string;
  };
}

interface FindNode {
  ref: string;
  depth: number;
  role: string;
  name: string;
  href?: string;
  placeholder?: string;
  options?: string[];
  meta?: FindNodeMeta;
}

interface A11yTreeOptions {
  findData?: boolean;
  fileInputRefs?: boolean;
  redactMaskedFields?: boolean;
}

interface A11yTreeResult {
  error?: string;
  pageContent: string;
  viewport: { width: number; height: number };
  fileInputRefs?: string[];
  findNodes?: FindNode[];
  findTruncated?: boolean;
  findMetaPartial?: boolean;
}

interface ResolvedElementRect {
  found: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  tagName?: string;
  error?: string;
}

declare global {
  interface Window {
    __browsmeElementMap?: Record<string, WeakRef<Element>>;
    __browsmeElementReverseMap?: WeakMap<Element, string>;
    __browsmeRefCounter?: number;
    __browsmeGenerateAccessibilityTree?: (
      filter?: string,
      maxDepth?: number | null,
      maxChars?: number | null,
      refId?: string | null,
      options?: A11yTreeOptions
    ) => A11yTreeResult;
    __browsmeCollectMarks?: (max?: number) => Array<{
      ref: string;
      role: string;
      name: string;
      x: number;
      y: number;
      width: number;
      height: number;
    }>;
    __browsmeResolveElement?: (
      refId: string,
      scrollIntoView?: boolean
    ) => ResolvedElementRect;
  }
}

(() => {
  if (!window.__browsmeElementMap) window.__browsmeElementMap = {};
  if (!window.__browsmeElementReverseMap) window.__browsmeElementReverseMap = new WeakMap();
  if (!window.__browsmeRefCounter) window.__browsmeRefCounter = 0;

  const SENSITIVE_SYMBOL = Symbol.for("browsme.sensitiveField");
  const SKIP_TEXT_TAGS = new Set([
    "script",
    "style",
    "template",
    "noscript",
    "textarea",
    "select",
    "option",
    "input"
  ]);
  const CONTAINER_TAGS = new Set([
    "tr",
    "li",
    "article",
    "dialog",
    "fieldset",
    "form",
    "aside",
    "section"
  ]);
  const CONTAINER_ROLES = new Set([
    "row",
    "listitem",
    "article",
    "dialog",
    "alertdialog"
  ]);
  const SENSITIVE_AUTOCOMPLETE = [
    "current-password",
    "new-password",
    "one-time-code",
    "cc-number",
    "cc-csc",
    "cc-exp",
    "cc-exp-month",
    "cc-exp-year"
  ];

  function quoteString(val: string): string {
    return (
      '"' +
      val
        .replace(/[\s\u0000-\u001f\u0085]+/g, " ")
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"') +
      '"'
    );
  }

  function cleanText(val: unknown, maxLen: number): string {
    if (val === null || val === undefined) return "";
    let s = String(val);
    if (s.length > maxLen * 4) s = s.slice(0, maxLen * 4);
    s = s.replace(/\s+/g, " ").trim();
    return s.length > maxLen ? s.slice(0, maxLen) : s;
  }

  function getDirectText(el: Element): string {
    let text = "";
    for (let i = 0; i < el.childNodes.length; i++) {
      const node = el.childNodes[i];
      if (node && node.nodeType === Node.TEXT_NODE) {
        text += node.textContent ?? "";
      }
    }
    return text.trim();
  }

  function findLabelForId(id: string): Element | null {
    try {
      return document.querySelector(`label[for="${id.replace(/["\\]/g, "\\$&")}"]`);
    } catch {
      return null;
    }
  }

  function isSensitiveField(el: Element, redactMasked: boolean): boolean {
    const attrType = (el.getAttribute("type") || "").toLowerCase();
    if (attrType === "password" || attrType === "hidden") return true;
    if ((el as unknown as Record<symbol, unknown>)[SENSITIVE_SYMBOL]) return true;

    const tag = el.tagName.toLowerCase();
    if (redactMasked) {
      const propType = String((el as HTMLInputElement).type || "").toLowerCase();
      if (propType === "password" || propType === "hidden") return true;
      if (
        tag === "textarea" ||
        ["text", "search", "email", "tel", "url", "number"].includes(propType)
      ) {
        const cs = window.getComputedStyle(el) as CSSStyleDeclaration & {
          webkitTextSecurity?: string;
        };
        const security = cs.webkitTextSecurity;
        const fontFamily = String(cs.fontFamily || "").toLowerCase();
        if (
          el.getRootNode() !== document ||
          (security && security !== "none") ||
          fontFamily.includes("text-security")
        ) {
          return true;
        }
      }
    }

    const autocomplete = (el.getAttribute("autocomplete") || "").toLowerCase();
    return SENSITIVE_AUTOCOMPLETE.some((token) => autocomplete.includes(token));
  }

  function getRole(el: Element): string {
    const rawRole = (el.getAttribute("role") || "")
      .trim()
      .split(/\s+/)[0]
      ?.replace(/[^A-Za-z-]/g, "");
    if (rawRole) return rawRole;

    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (tag === "input") {
      if (type === "submit" || type === "button" || type === "file") return "button";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      return "textbox";
    }
    const roleMap: Record<string, string> = {
      a: "link",
      button: "button",
      select: "combobox",
      textarea: "textbox",
      h1: "heading",
      h2: "heading",
      h3: "heading",
      h4: "heading",
      h5: "heading",
      h6: "heading",
      img: "image",
      nav: "navigation",
      main: "main",
      header: "banner",
      footer: "contentinfo",
      section: "region",
      article: "article",
      aside: "complementary",
      form: "form",
      table: "table",
      ul: "list",
      ol: "list",
      li: "listitem",
      label: "label"
    };
    return roleMap[tag] ?? "generic";
  }

  function isVisible(el: Element): boolean {
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") {
      return false;
    }
    const htmlEl = el as HTMLElement;
    return htmlEl.offsetWidth > 0 && htmlEl.offsetHeight > 0;
  }

  function isInteractive(el: Element): boolean {
    const tag = el.tagName.toLowerCase();
    return (
      ["a", "button", "input", "select", "textarea", "details", "summary"].includes(tag) ||
      el.getAttribute("onclick") !== null ||
      el.getAttribute("tabindex") !== null ||
      el.getAttribute("role") === "button" ||
      el.getAttribute("role") === "link" ||
      el.getAttribute("contenteditable") === "true"
    );
  }

  function isLandmark(el: Element): boolean {
    const tag = el.tagName.toLowerCase();
    return (
      [
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "nav",
        "main",
        "header",
        "footer",
        "section",
        "article",
        "aside"
      ].includes(tag) || el.getAttribute("role") !== null
    );
  }

  function getAccessibleName(el: Element, redactMasked: boolean): string {
    const tag = el.tagName.toLowerCase();
    if (tag === "select") {
      if (isSensitiveField(el, redactMasked)) {
        const aria = el.getAttribute("aria-label")?.trim();
        if (aria) return aria;
        const title = el.getAttribute("title")?.trim();
        if (title) return title;
        if (el.id) {
          const lbl = findLabelForId(el.id);
          if (lbl) {
            const t = getDirectText(lbl);
            if (t) return t;
          }
        }
        return "[value redacted]";
      }
      const sel = el as HTMLSelectElement;
      const opt = sel.querySelector("option[selected]") || sel.options[sel.selectedIndex];
      if (opt?.textContent) return opt.textContent.trim();
    }

    const aria = el.getAttribute("aria-label")?.trim();
    if (aria) return aria;
    const placeholder = el.getAttribute("placeholder")?.trim();
    if (placeholder) return placeholder;
    const title = el.getAttribute("title")?.trim();
    if (title) return title;
    const alt = el.getAttribute("alt")?.trim();
    if (alt) return alt;

    if (el.id) {
      const lbl = findLabelForId(el.id);
      if (lbl) {
        const t = getDirectText(lbl);
        if (t) return t;
      }
    }

    if (tag === "input" || tag === "textarea" || tag === "select") {
      const parentLabel = el.closest("label");
      if (parentLabel) {
        const t = getDirectText(parentLabel) || cleanText(parentLabel.textContent, 100);
        if (t) return t;
      }
    }

    if (tag === "input") {
      const inp = el as HTMLInputElement;
      const type = (el.getAttribute("type") || "").toLowerCase();
      const attrVal = el.getAttribute("value");
      if (type === "submit" && attrVal?.trim()) return attrVal.trim();
      if (isSensitiveField(el, redactMasked)) {
        return inp.value ? "[value redacted]" : "";
      }
      if (inp.value && inp.value.length < 50 && inp.value.trim()) {
        return inp.value.trim();
      }
    }

    if (tag === "textarea" && isSensitiveField(el, redactMasked)) {
      return (el as HTMLTextAreaElement).value ? "[value redacted]" : "";
    }

    if (tag === "button" || tag === "a" || tag === "summary") {
      const direct = getDirectText(el);
      if (direct) return direct;
      const inner = el.textContent?.trim();
      if (inner) return inner.slice(0, 120);
    }

    if (/^h[1-6]$/.test(tag)) {
      const text = el.textContent?.trim();
      if (text) return text.slice(0, 100);
    }

    if (tag === "img") return "";

    const direct = getDirectText(el);
    if (direct && direct.length >= 3) {
      return direct.length > 100 ? direct.slice(0, 100) + "..." : direct;
    }

    return "";
  }

  function extractSnippetText(el: Element, maxLen: number, skipNestedInteractive = false): string {
    if (SKIP_TEXT_TAGS.has(el.tagName.toLowerCase())) return "";
    let out = "";
    const stack: Node[] = [el];
    let steps = 0;
    while (stack.length && out.length < maxLen && steps < 300) {
      const node = stack.pop()!;
      steps++;
      if (node.nodeType === Node.TEXT_NODE) {
        const t = cleanText(node.nodeValue, maxLen);
        if (t) out += " " + t;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const curEl = node as Element;
        if (curEl !== el) {
          const tag = curEl.tagName.toLowerCase();
          if (SKIP_TEXT_TAGS.has(tag)) continue;
          if (skipNestedInteractive && isInteractive(curEl)) continue;
          const aria = curEl.getAttribute("aria-label");
          if (aria) {
            out += " " + aria.slice(0, maxLen);
            continue;
          }
          if (tag === "img") {
            out += " " + (curEl.getAttribute("alt") || "").slice(0, maxLen);
            continue;
          }
        }
        const children = curEl.childNodes;
        for (let i = Math.min(children.length, 50) - 1; i >= 0; i--) {
          const child = children[i];
          if (child) stack.push(child);
        }
      }
    }
    return cleanText(out, maxLen);
  }

  function resolveIdsText(idList: string | null, maxLen: number): string {
    if (!idList) return "";
    const parts = idList.trim().split(/\s+/).slice(0, 3);
    const out: string[] = [];
    for (const id of parts) {
      const target = id ? Document.prototype.getElementById.call(document, id) : null;
      if (target) out.push(extractSnippetText(target, maxLen));
    }
    return cleanText(out.join(" "), maxLen);
  }

  function hasSimilarSibling(el: Element): boolean {
    const parent = el.parentElement;
    if (!parent || !el.className || typeof el.className !== "string") return false;
    const children = parent.children;
    for (let i = 0; i < children.length && i < 30; i++) {
      const sib = children[i];
      if (sib && sib !== el && sib.tagName === el.tagName && sib.className === el.className) {
        return true;
      }
    }
    return false;
  }

  function findContainerContext(el: Element): string {
    const tag = el.tagName;
    let cur: Element = el;
    let best: Element | null = null;
    let tooManySameTags = false;
    for (let depth = 0; depth < 6; depth++) {
      const parent = cur.parentElement;
      if (!parent || parent === document.body) break;
      const pTag = parent.tagName.toLowerCase();
      const pRole = (parent.getAttribute("role") || "").toLowerCase();
      if (
        CONTAINER_TAGS.has(pTag) ||
        CONTAINER_ROLES.has(pRole) ||
        (hasSimilarSibling(parent) &&
          extractSnippetText(parent, 40, true).replace(/[\s\d!-\/:-@[-`{-~]/g, "").length >= 3)
      ) {
        best = parent;
        break;
      }
      tooManySameTags = tooManySameTags || parent.getElementsByTagName(tag).length > 3;
      if (!tooManySameTags) best = parent;
      cur = parent;
    }
    return best ? extractSnippetText(best, 200) : "";
  }

  function buildMeta(el: Element, role: string, redactMasked: boolean): FindNodeMeta {
    const tag = el.tagName.toLowerCase();
    const rect = el.getBoundingClientRect();
    const visible =
      typeof el.checkVisibility === "function"
        ? el.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
            opacityProperty: true,
            visibilityProperty: true
          })
        : isVisible(el);

    const texts: FindNodeMeta["texts"] = {};
    const aria = el.getAttribute("aria-label");
    if (aria) texts.aria = cleanText(aria, 120);

    const labelParts: string[] = [];
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) labelParts.push(resolveIdsText(labelledBy, 120));
    const labels = (el as HTMLInputElement).labels;
    if (labels?.length) {
      for (let i = 0; i < labels.length && i < 3; i++) {
        const lbl = labels[i];
        if (lbl) labelParts.push(extractSnippetText(lbl, 120));
      }
    }
    if (labelParts.length) texts.label = cleanText(labelParts.join(" "), 160);

    const placeholder = el.getAttribute("placeholder");
    if (placeholder) texts.placeholder = cleanText(placeholder, 120);
    const title = el.getAttribute("title");
    if (title) texts.title = cleanText(title, 120);
    const alt = el.getAttribute("alt");
    if (alt) texts.alt = cleanText(alt, 120);

    const type = (el.getAttribute("type") || "").toLowerCase();
    if (tag === "input" && ["submit", "button", "reset"].includes(type) && !isSensitiveField(el, redactMasked)) {
      const val = el.getAttribute("value");
      if (val) texts.value = cleanText(val, 120);
    }

    if (isInteractive(el) && tag !== "input" && tag !== "select" && tag !== "textarea") {
      const txt = extractSnippetText(el, 150);
      if (txt) texts.text = txt;
    }

    if (isInteractive(el) || role === "image") {
      const container = findContainerContext(el);
      if (container) texts.container = container;
    }

    const idTokens: string[] = [];
    for (const attr of ["id", "name", "data-testid", "data-test-id", "data-test", "data-qa", "data-cy"]) {
      const v = el.getAttribute(attr);
      if (v) idTokens.push(cleanText(v, 60));
    }
    if (idTokens.length) texts.ids = cleanText(idTokens.join(" "), 160);

    const desc = el.getAttribute("aria-describedby");
    if (desc) texts.describedby = resolveIdsText(desc, 120);

    return {
      visible: visible && rect.width > 0 && rect.height > 0,
      inViewport:
        rect.top < window.innerHeight &&
        rect.bottom > 0 &&
        rect.left < window.innerWidth &&
        rect.right > 0,
      disabled: Boolean((el as HTMLButtonElement).disabled) || el.getAttribute("aria-disabled") === "true",
      texts
    };
  }

  function isFileInput(el: Element): boolean {
    return (
      el.tagName.toLowerCase() === "input" &&
      (el.getAttribute("type") || "").toLowerCase() === "file"
    );
  }

  function shouldIncludeElement(
    el: Element,
    filter: string,
    hasRootRef: boolean,
    redactMasked: boolean
  ): boolean {
    const tag = el.tagName.toLowerCase();
    if (["script", "style", "meta", "link", "title", "noscript"].includes(tag)) return false;
    if (isFileInput(el)) return true;
    if (filter !== "all" && el.getAttribute("aria-hidden") === "true") return false;
    if (filter !== "all" && !isVisible(el)) return false;
    if (filter !== "all" && !hasRootRef) {
      const rect = el.getBoundingClientRect();
      if (
        !(
          rect.top < window.innerHeight &&
          rect.bottom > 0 &&
          rect.left < window.innerWidth &&
          rect.right > 0
        )
      ) {
        return false;
      }
    }
    if (filter === "interactive") return isInteractive(el);
    if (isInteractive(el) || isLandmark(el)) return true;
    if (getAccessibleName(el, redactMasked).length > 0) return true;
    const role = getRole(el);
    return role !== "generic" && role !== "image";
  }

  function getOrCreateRef(el: Element): string {
    const rev = window.__browsmeElementReverseMap!;
    const map = window.__browsmeElementMap!;
    let ref = rev.get(el) || null;
    if (ref) {
      const existing = map[ref];
      if (!existing || existing.deref() !== el) ref = null;
    }
    if (!ref) {
      window.__browsmeRefCounter = (window.__browsmeRefCounter || 0) + 1;
      ref = `ref_${window.__browsmeRefCounter}`;
      map[ref] = new WeakRef(el);
      rev.set(el, ref);
    }
    return ref;
  }

  window.__browsmeGenerateAccessibilityTree = function (
    filter = "all",
    maxDepth = 15,
    maxChars = 50000,
    refId = null,
    options: A11yTreeOptions = {}
  ): A11yTreeResult {
    try {
      const lines: string[] = [];
      const findNodes: FindNode[] | null = options.findData ? [] : null;
      const fileInputRefs: string[] | null = options.fileInputRefs ? [] : null;
      const redactMasked = Boolean(options.redactMaskedFields);
      const effectiveDepth = maxDepth ?? 15;
      const deadline = Date.now() + 1500;
      let metaBytes = 0;
      let metaPartial = false;
      let elementCount = 0;
      const MAX_ELEMENTS = 10000;

      function visit(el: Element, depth: number): void {
        if (elementCount >= MAX_ELEMENTS || depth > effectiveDepth || !el || !el.tagName) return;
        const include = shouldIncludeElement(el, filter, Boolean(refId), redactMasked) || (Boolean(refId) && depth === 0);

        if (include) {
          const role = getRole(el);
          const name = getAccessibleName(el, redactMasked);
          const ref = getOrCreateRef(el);
          elementCount++;

          let line = `${" ".repeat(depth)}${role}`;
          if (name) {
            line += ` ${quoteString(name.replace(/\s+/g, " ").slice(0, 100))}`;
          }
          line += ` [${ref}]`;
          const href = el.getAttribute("href");
          if (href) line += ` href=${quoteString(href)}`;
          const type = el.getAttribute("type");
          if (type) line += ` type=${quoteString(type)}`;
          const placeholder = el.getAttribute("placeholder");
          if (placeholder) line += ` placeholder=${quoteString(placeholder)}`;
          if (isFileInput(el)) {
            const accept = el.getAttribute("accept");
            if (accept) line += ` accept=${quoteString(accept)}`;
            if ((el as HTMLInputElement).multiple) line += " multiple";
            if (!isVisible(el)) line += " (hidden)";
          }
          lines.push(line);

          if (findNodes) {
            const node: FindNode = {
              ref,
              depth,
              role: isFileInput(el) ? "file-input" : cleanText(role, 40),
              name
            };
            if (href) node.href = cleanText(href, 200);
            if (placeholder) node.placeholder = cleanText(placeholder, 120);
            if (!metaPartial && el.tagName.toLowerCase() === "select" && !isSensitiveField(el, redactMasked)) {
              const opts: string[] = [];
              const sel = el as HTMLSelectElement;
              for (let i = 0; i < sel.options.length && i < 300; i++) {
                const optText = cleanText(sel.options[i]?.textContent, 100);
                if (optText) {
                  opts.push(optText);
                  metaBytes += optText.length;
                }
              }
              node.options = opts;
            }
            if (!metaPartial) {
              if (Date.now() > deadline || metaBytes > 1_500_000) {
                metaPartial = true;
              } else {
                node.meta = buildMeta(el, role, redactMasked);
                metaBytes += JSON.stringify(node.meta.texts).length;
              }
            }
            findNodes.push(node);
          }

          if (fileInputRefs && isFileInput(el)) {
            fileInputRefs.push(ref);
          }

          if (el.tagName.toLowerCase() === "select" && !isSensitiveField(el, redactMasked)) {
            const sel = el as HTMLSelectElement;
            for (let i = 0; i < sel.options.length; i++) {
              const opt = sel.options[i];
              if (!opt) continue;
              let optLine = `${" ".repeat(depth + 1)}option`;
              const optText = opt.textContent ? opt.textContent.trim().replace(/\s+/g, " ").slice(0, 100) : "";
              if (optText) optLine += ` ${quoteString(optText)}`;
              if (opt.selected) optLine += " (selected)";
              if (opt.value && opt.value !== optText) optLine += ` value=${quoteString(opt.value)}`;
              lines.push(optLine);
            }
          }
        }

        if ((el.tagName.toLowerCase() !== "select" || !isSensitiveField(el, redactMasked)) && depth < effectiveDepth) {
          const nextDepth = include ? depth + 1 : depth;
          if (el.children) {
            for (let i = 0; i < el.children.length; i++) {
              const child = el.children[i];
              if (child) visit(child, nextDepth);
            }
          }
          const sr = (el as HTMLElement).shadowRoot;
          if (sr?.children) {
            for (let i = 0; i < sr.children.length; i++) {
              const child = sr.children[i];
              if (child) visit(child, nextDepth);
            }
          }
        }
      }

      if (refId) {
        const entry = window.__browsmeElementMap?.[refId];
        const target = entry?.deref();
        if (!target) {
          return {
            error: `Element with ref '${refId}' not found or removed. Call read_page without ref_id to refresh.`,
            pageContent: "",
            viewport: { width: window.innerWidth, height: window.innerHeight }
          };
        }
        visit(target, 0);
      } else if (document.body) {
        visit(document.body, 0);
      }

      const map = window.__browsmeElementMap!;
      for (const key of Object.keys(map)) {
        if (!map[key]?.deref()) delete map[key];
      }

      let output = lines.join("\n");
      if (elementCount >= MAX_ELEMENTS) {
        output += `\n[truncated at ${MAX_ELEMENTS} elements — use ref_id or smaller depth to focus]`;
      }
      if (maxChars !== null && maxChars !== undefined && output.length > maxChars) {
        const fullLen = output.length;
        let cut = output.lastIndexOf("\n", maxChars);
        if (cut <= 0) cut = Math.max(0, maxChars);
        output =
          output.slice(0, cut) +
          `\n[output truncated at ${maxChars} of ${fullLen} characters — pass a larger max_chars or use depth/ref_id]`;
      }

      const result: A11yTreeResult = {
        pageContent: output,
        viewport: { width: window.innerWidth, height: window.innerHeight }
      };
      if (fileInputRefs) result.fileInputRefs = fileInputRefs;
      if (findNodes) {
        result.findNodes = findNodes;
        result.findTruncated = elementCount >= MAX_ELEMENTS;
        result.findMetaPartial = metaPartial;
      }
      return result;
    } catch (err) {
      throw new Error(
        `Error generating accessibility tree: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  /** Visible interactive elements inside the viewport, for set-of-marks screenshots. */
  window.__browsmeCollectMarks = function (max = 80) {
    const out: Array<{ ref: string; role: string; name: string; x: number; y: number; width: number; height: number }> = [];
    const seen = new Set<Element>();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const visit = (root: Document | ShadowRoot) => {
      const all = root.querySelectorAll("*");
      for (let i = 0; i < all.length && out.length < max; i++) {
        const el = all[i]!;
        const sr = (el as HTMLElement).shadowRoot;
        if (sr) visit(sr);
        if (seen.has(el) || !isInteractive(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
        if (!isVisible(el)) continue;
        // Skip elements fully covered by something else (e.g. behind a modal).
        const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2));
        const cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
        const hit = (root as Document).elementFromPoint?.(cx, cy) ?? document.elementFromPoint(cx, cy);
        if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) continue;
        seen.add(el);
        out.push({
          ref: getOrCreateRef(el),
          role: getRole(el),
          name: cleanText(getAccessibleName(el, true) || extractSnippetText(el, 60), 60),
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height)
        });
      }
    };
    visit(document);
    return out;
  };

  window.__browsmeResolveElement = function (
    refId: string,
    scrollIntoView = true
  ): ResolvedElementRect {
    const entry = window.__browsmeElementMap?.[refId];
    const el = entry?.deref();
    if (!el || !el.isConnected) {
      return {
        found: false,
        error: `Element '${refId}' not found or disconnected from DOM. Run read_page or find again.`
      };
    }
    if (scrollIntoView) {
      el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
    }
    const rect = el.getBoundingClientRect();
    return {
      found: true,
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      width: rect.width,
      height: rect.height,
      tagName: el.tagName.toLowerCase()
    };
  };
})();
