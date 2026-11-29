import type { AccessibilityFindNode } from "./types.js";

export function extractDomain(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function normalizeUrlPattern(raw: string): string {
  let pattern = raw.trim().toLowerCase();
  pattern = pattern.replace(/^https?:\/\//, "").replace(/^www\./, "");
  if (!pattern) return "";
  if (!pattern.includes("/")) {
    pattern = `${pattern}/*`;
  }
  return pattern;
}

export function matchesUrlPattern(url: string, rawPattern: string): boolean {
  const normPattern = normalizeUrlPattern(rawPattern);
  if (!normPattern) return false;

  let target = "";
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    target = `${host}${parsed.pathname}${parsed.search}`.toLowerCase();
  } catch {
    target = url.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
  }

  const escaped = normPattern
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  const regex = new RegExp(`^${escaped}$`, "i");
  return regex.test(target);
}

const SENSITIVE_QUERY_PARAM_RE =
  /^(?:token|key|api[_-]?key|secret|pass(?:word|wd)?|auth|access[_-]?token|refresh[_-]?token|sig(?:nature)?|code|session(?:id)?|jwt|bearer|credential)$/i;

export function redactSensitiveUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    let changed = false;
    parsed.searchParams.forEach((_value, key) => {
      if (SENSITIVE_QUERY_PARAM_RE.test(key)) {
        parsed.searchParams.set(key, "REDACTED");
        changed = true;
      }
    });
    return changed ? parsed.toString() : rawUrl;
  } catch {
    return rawUrl;
  }
}

// Role synonym table ported from old extension for accurate local natural-language element matching
const ROLE_SYNONYMS = new Map<string, string[]>([
  ["button", ["button"]],
  ["btn", ["button"]],
  ["submit", ["button"]],
  ["cta", ["button"]],
  ["link", ["link"]],
  ["anchor", ["link"]],
  ["url", ["link"]],
  ["input", ["textbox", "combobox", "checkbox", "radio", "file-input"]],
  ["field", ["textbox", "combobox"]],
  ["textbox", ["textbox"]],
  ["textarea", ["textbox"]],
  ["search", ["textbox", "searchbox"]],
  ["searchbox", ["textbox", "searchbox"]],
  ["select", ["combobox", "listbox"]],
  ["dropdown", ["combobox", "listbox"]],
  ["combobox", ["combobox"]],
  ["checkbox", ["checkbox"]],
  ["check", ["checkbox"]],
  ["radio", ["radio"]],
  ["file", ["file-input"]],
  ["upload", ["file-input", "button"]],
  ["heading", ["heading"]],
  ["header", ["heading", "banner"]],
  ["title", ["heading"]],
  ["image", ["image", "img"]],
  ["img", ["image", "img"]],
  ["icon", ["image", "button"]],
  ["tab", ["tab"]],
  ["menu", ["menu", "menuitem"]],
  ["dialog", ["dialog", "alertdialog"]],
  ["modal", ["dialog", "alertdialog"]]
]);

const STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "to",
  "for",
  "of",
  "in",
  "on",
  "at",
  "with",
  "and",
  "or",
  "element",
  "item",
  "control",
  "bar",
  "box"
]);

const ROLE_ALSO_CONTENT = new Set([
  "search",
  "upload",
  "title",
  "header",
  "tab",
  "menu",
  "submit"
]);

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "combobox",
  "checkbox",
  "radio",
  "file-input",
  "searchbox",
  "menuitem",
  "tab",
  "switch"
]);

function normalizeText(value: string): string {
  return value
    .replace(/\u0130/g, "i")
    .toLowerCase()
    .replace(/\u0131/g, "i")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    // Keep letters/digits of every script; the old [^a-z0-9] filter erased
    // Cyrillic, Greek, Arabic, CJK and Turkish 'ı', so find() matched nothing.
    .replace(/[^\p{L}\p{N}\s_-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stemToken(token: string): string {
  if (token.length > 4 && token.endsWith("ing")) return token.slice(0, -3);
  if (token.length > 3 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function tokenizeList(values: Array<string | undefined>): Set<string> {
  const out = new Set<string>();
  for (const val of values) {
    if (!val) continue;
    const norm = normalizeText(val);
    if (!norm) continue;
    for (const part of norm.split(/[\s_-]+/)) {
      if (part) {
        out.add(part);
        out.add(stemToken(part));
      }
    }
  }
  return out;
}

function fuzzyTokenMatch(queryToken: string, candidateToken: string): boolean {
  if (queryToken === candidateToken) return true;
  if (queryToken.length >= 3 && candidateToken.includes(queryToken)) return true;
  if (candidateToken.length >= 4 && queryToken.includes(candidateToken)) return true;
  return false;
}

export interface ScoredFindResult {
  node: AccessibilityFindNode;
  score: number;
}

export interface FindScoreSummary {
  matches: ScoredFindResult[];
  totalPositiveMatches: number;
  moreMatchesHint?: string;
}

export function scoreFindNodes(
  nodes: AccessibilityFindNode[],
  query: string,
  limit = 20
): FindScoreSummary {
  const rawTokens = normalizeText(query)
    .split(/\s+/)
    .filter(Boolean);

  const targetRoles = new Set<string>();
  const contentTokens: string[] = [];

  for (const tok of rawTokens) {
    const mapped = ROLE_SYNONYMS.get(tok) ?? ROLE_SYNONYMS.get(stemToken(tok));
    if (mapped) {
      for (const r of mapped) targetRoles.add(r);
      if (ROLE_ALSO_CONTENT.has(tok) || ROLE_ALSO_CONTENT.has(stemToken(tok))) {
        contentTokens.push(tok);
      }
    } else if (!STOP_WORDS.has(tok)) {
      contentTokens.push(tok);
    }
  }

  const roleOnlyQuery = contentTokens.length === 0 && targetRoles.size > 0;
  if (contentTokens.length === 0) {
    contentTokens.push(...rawTokens.slice(0, 16));
  }

  const queryTokens = Array.from(new Set(contentTokens.map(stemToken))).slice(0, 16);
  const phrase = contentTokens.join(" ");

  const scored: Array<{ node: AccessibilityFindNode; index: number; score: number }> = [];

  nodes.forEach((node, index) => {
    const roleMatch = targetRoles.has(node.role);
    if (roleOnlyQuery && !roleMatch) return;

    const texts = node.meta?.texts ?? {};
    const primaryTokens = tokenizeList([
      node.name,
      texts.label,
      texts.aria,
      texts.placeholder ?? node.placeholder,
      texts.title,
      texts.alt,
      texts.value,
      texts.text,
      node.role === "file-input" ? "file files upload attach" : undefined,
      ...(node.options ?? []).slice(0, 30)
    ]);
    const secondaryTokens = tokenizeList([texts.ids, node.href]);
    const tertiaryTokens = tokenizeList([texts.container, texts.describedby]);

    const tiers: Array<[Set<string>, number]> = [
      [primaryTokens, 1.0],
      [secondaryTokens, 0.5],
      [tertiaryTokens, 0.3]
    ];

    let totalTokenScore = 0;
    for (const qTok of queryTokens) {
      let best = 0;
      for (const [tierSet, weight] of tiers) {
        if (tierSet.has(qTok)) {
          best = Math.max(best, weight);
        } else if (best < weight) {
          for (const candidate of tierSet) {
            if (fuzzyTokenMatch(qTok, candidate)) {
              best = Math.max(best, 0.7 * weight);
              break;
            }
          }
        }
      }
      totalTokenScore += best;
    }

    let score = queryTokens.length > 0 ? totalTokenScore / queryTokens.length : 0;
    if (score === 0 && !roleMatch) return;

    if (roleMatch) score += 0.3;

    if (phrase) {
      const candidateStrings = [
        node.name,
        texts.aria,
        texts.label,
        texts.text,
        texts.placeholder
      ].filter((v): v is string => Boolean(v));
      if (
        candidateStrings.some((s) => normalizeText(s).includes(phrase))
      ) {
        score += 0.3;
      }
    }

    if (node.meta && !node.meta.visible) {
      score *= 0.8;
    }

    scored.push({ node, index, score });
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      Number(INTERACTIVE_ROLES.has(b.node.role)) - Number(INTERACTIVE_ROLES.has(a.node.role)) ||
      a.index - b.index
  );

  const seenIndices = new Set(scored.map((s) => s.index));
  const addFallback = (pred: (n: AccessibilityFindNode) => boolean) => {
    nodes.forEach((node, index) => {
      if (!seenIndices.has(index) && pred(node)) {
        seenIndices.add(index);
        scored.push({ node, index, score: 0 });
      }
    });
  };

  if (targetRoles.size > 0 && scored.length < limit) {
    addFallback((n) => targetRoles.has(n.role));
  }
  if (scored.length === 0) {
    addFallback(
      (n) =>
        INTERACTIVE_ROLES.has(n.role) &&
        Boolean(n.meta?.visible) &&
        Boolean(n.meta?.inViewport)
    );
  }

  const positiveCount = scored.filter((s) => s.score > 0).length;
  const top = scored.slice(0, limit).map(({ node, score }) => ({ node, score }));

  let moreMatchesHint: string | undefined;
  if (scored[limit] && scored[limit].score > 0 && scored[limit].score === scored[0]?.score) {
    moreMatchesHint = "More equally strong matches exist; try a more specific query.";
  } else if (positiveCount > limit) {
    moreMatchesHint = `Showing top ${limit} of ${positiveCount} matching elements.`;
  }

  return {
    matches: top,
    totalPositiveMatches: positiveCount,
    moreMatchesHint
  };
}
