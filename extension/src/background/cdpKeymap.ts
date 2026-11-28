export interface KeyDefinition {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
  unmodifiedText?: string;
  location?: number;
  isKeypad?: boolean;
  shiftRequired?: boolean;
}

export interface ParsedKeyStep {
  type: "key" | "text";
  keyInfo?: KeyDefinition;
  modifiers: number;
  commands: string[];
  loneModifier?: boolean;
  text?: string;
}

// CDP modifier bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8
export const MODIFIER_BITS: Record<string, number> = {
  alt: 1,
  option: 1,
  ctrl: 2,
  control: 2,
  cmd: 4,
  command: 4,
  meta: 4,
  win: 4,
  windows: 4,
  super: 4,
  shift: 8
};

export const KEY_CODES: Record<string, KeyDefinition> = {
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r", unmodifiedText: "\r" },
  Return: { key: "Enter", code: "Enter", keyCode: 13, text: "\r", unmodifiedText: "\r" },
  NumpadEnter: {
    key: "Enter",
    code: "NumpadEnter",
    keyCode: 13,
    text: "\r",
    unmodifiedText: "\r",
    location: 3,
    isKeypad: true
  },
  Shift: { key: "Shift", code: "ShiftLeft", keyCode: 16, location: 1 },
  Control: { key: "Control", code: "ControlLeft", keyCode: 17, location: 1 },
  Ctrl: { key: "Control", code: "ControlLeft", keyCode: 17, location: 1 },
  Alt: { key: "Alt", code: "AltLeft", keyCode: 18, location: 1 },
  Option: { key: "Alt", code: "AltLeft", keyCode: 18, location: 1 },
  Meta: { key: "Meta", code: "MetaLeft", keyCode: 91, location: 1 },
  Cmd: { key: "Meta", code: "MetaLeft", keyCode: 91, location: 1 },
  Command: { key: "Meta", code: "MetaLeft", keyCode: 91, location: 1 },
  Pause: { key: "Pause", code: "Pause", keyCode: 19 },
  CapsLock: { key: "CapsLock", code: "CapsLock", keyCode: 20 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Esc: { key: "Escape", code: "Escape", keyCode: 27 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  " ": { key: " ", code: "Space", keyCode: 32, text: " " },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  End: { key: "End", code: "End", keyCode: 35 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  Left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  Up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  Down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  Insert: { key: "Insert", code: "Insert", keyCode: 45 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  F1: { key: "F1", code: "F1", keyCode: 112 },
  F2: { key: "F2", code: "F2", keyCode: 113 },
  F3: { key: "F3", code: "F3", keyCode: 114 },
  F4: { key: "F4", code: "F4", keyCode: 115 },
  F5: { key: "F5", code: "F5", keyCode: 116 },
  F6: { key: "F6", code: "F6", keyCode: 117 },
  F7: { key: "F7", code: "F7", keyCode: 118 },
  F8: { key: "F8", code: "F8", keyCode: 119 },
  F9: { key: "F9", code: "F9", keyCode: 120 },
  F10: { key: "F10", code: "F10", keyCode: 121 },
  F11: { key: "F11", code: "F11", keyCode: 122 },
  F12: { key: "F12", code: "F12", keyCode: 123 },
  ";": { key: ";", code: "Semicolon", keyCode: 186, text: ";" },
  ":": { key: ":", code: "Semicolon", keyCode: 186, text: ":", unmodifiedText: ";", shiftRequired: true },
  "=": { key: "=", code: "Equal", keyCode: 187, text: "=" },
  "+": { key: "+", code: "Equal", keyCode: 187, text: "+", unmodifiedText: "=", shiftRequired: true },
  ",": { key: ",", code: "Comma", keyCode: 188, text: "," },
  "<": { key: "<", code: "Comma", keyCode: 188, text: "<", unmodifiedText: ",", shiftRequired: true },
  "-": { key: "-", code: "Minus", keyCode: 189, text: "-" },
  _: { key: "_", code: "Minus", keyCode: 189, text: "_", unmodifiedText: "-", shiftRequired: true },
  ".": { key: ".", code: "Period", keyCode: 190, text: "." },
  ">": { key: ">", code: "Period", keyCode: 190, text: ">", unmodifiedText: ".", shiftRequired: true },
  "/": { key: "/", code: "Slash", keyCode: 191, text: "/" },
  "?": { key: "?", code: "Slash", keyCode: 191, text: "?", unmodifiedText: "/", shiftRequired: true },
  "`": { key: "`", code: "Backquote", keyCode: 192, text: "`" },
  "~": { key: "~", code: "Backquote", keyCode: 192, text: "~", unmodifiedText: "`", shiftRequired: true },
  "[": { key: "[", code: "BracketLeft", keyCode: 219, text: "[" },
  "{": { key: "{", code: "BracketLeft", keyCode: 219, text: "{", unmodifiedText: "[", shiftRequired: true },
  "\\": { key: "\\", code: "Backslash", keyCode: 220, text: "\\" },
  "|": { key: "|", code: "Backslash", keyCode: 220, text: "|", unmodifiedText: "\\", shiftRequired: true },
  "]": { key: "]", code: "BracketRight", keyCode: 221, text: "]" },
  "}": { key: "}", code: "BracketRight", keyCode: 221, text: "}", unmodifiedText: "]", shiftRequired: true },
  "'": { key: "'", code: "Quote", keyCode: 222, text: "'" },
  '"': { key: '"', code: "Quote", keyCode: 222, text: '"', unmodifiedText: "'", shiftRequired: true }
};

const UNSHIFTED_TO_SHIFTED: Record<string, string> = {
  ";": ":",
  "=": "+",
  ",": "<",
  "-": "_",
  ".": ">",
  "/": "?",
  "`": "~",
  "[": "{",
  "\\": "|",
  "]": "}",
  "'": '"'
};

const SHIFTED_NUMBERS: Record<string, string> = {
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0"
};

for (let c = 65; c <= 90; c++) {
  const upper = String.fromCharCode(c);
  const lower = upper.toLowerCase();
  UNSHIFTED_TO_SHIFTED[lower] = upper;
  KEY_CODES[lower] = { key: lower, code: `Key${upper}`, keyCode: c, text: lower };
  KEY_CODES[upper] = {
    key: upper,
    code: `Key${upper}`,
    keyCode: c,
    text: upper,
    unmodifiedText: lower,
    shiftRequired: true
  };
}

for (let d = 0; d <= 9; d++) {
  const s = String(d);
  KEY_CODES[s] = { key: s, code: `Digit${s}`, keyCode: 48 + d, text: s };
}

for (const [sym, digit] of Object.entries(SHIFTED_NUMBERS)) {
  UNSHIFTED_TO_SHIFTED[digit] = sym;
  KEY_CODES[sym] = {
    key: sym,
    code: `Digit${digit}`,
    keyCode: 48 + Number(digit),
    text: sym,
    unmodifiedText: digit,
    shiftRequired: true
  };
}

const KEY_ALIASES = new Map<string, KeyDefinition>();
for (const [k, def] of Object.entries(KEY_CODES)) {
  if (k.length > 1) {
    KEY_ALIASES.set(k.toLowerCase(), def);
  }
}

export function getKeyDefinition(token: string): KeyDefinition | undefined {
  if (KEY_CODES[token]) return KEY_CODES[token];
  return KEY_ALIASES.get(token.toLowerCase());
}

export function parseModifierString(modifiers?: string): number {
  if (!modifiers) return 0;
  let mask = 0;
  for (const part of modifiers.split("+")) {
    const bit = MODIFIER_BITS[part.trim().toLowerCase()];
    if (bit) mask |= bit;
  }
  return mask;
}

function getEditingCommands(
  keyCode: string,
  modifiers: number,
  platform: "mac" | "other"
): string[] {
  const primary = platform === "mac" ? 4 : 2; // Meta on mac, Ctrl elsewhere
  if ((modifiers & primary) !== primary) return [];
  const hasShift = (modifiers & 8) === 8;
  switch (keyCode) {
    case "KeyA":
      return hasShift ? [] : ["selectAll"];
    case "KeyC":
      return hasShift ? [] : ["copy"];
    case "KeyV":
      return hasShift ? [] : ["paste"];
    case "KeyX":
      return hasShift ? [] : ["cut"];
    case "KeyZ":
      return hasShift ? ["redo"] : ["undo"];
    case "KeyY":
      return platform === "other" && !hasShift ? ["redo"] : [];
    default:
      return [];
  }
}

export function parseKeyToken(
  token: string,
  platform: "mac" | "other" = "mac"
): ParsedKeyStep {
  if (token === "+" || !token.includes("+")) {
    const def = getKeyDefinition(token);
    if (def) {
      const modBit = MODIFIER_BITS[token.toLowerCase()];
      if (modBit !== undefined) {
        return {
          type: "key",
          keyInfo: def,
          modifiers: modBit,
          commands: [],
          loneModifier: true
        };
      }
      return {
        type: "key",
        keyInfo: def,
        modifiers: def.shiftRequired ? 8 : 0,
        commands: []
      };
    }
    if (Array.from(token).length === 1) {
      return { type: "text", modifiers: 0, commands: [], text: token };
    }
    throw new Error(`Unknown key '${token}'.`);
  }

  const lower = token.toLowerCase();
  const rawParts = lower.endsWith("++")
    ? [...lower.slice(0, -2).split("+"), "+"]
    : lower.split("+");

  let modifiers = 0;
  const nonModifiers: string[] = [];
  for (const part of rawParts) {
    const bit = MODIFIER_BITS[part];
    if (bit !== undefined) {
      modifiers |= bit;
    } else {
      nonModifiers.push(part);
    }
  }

  if (nonModifiers.length === 0 || nonModifiers.includes("")) {
    throw new Error(
      `Incomplete key chord '${token}'. Join modifiers and a key with '+', e.g. 'ctrl+a' or 'shift++'.`
    );
  }
  if (nonModifiers.length > 1) {
    throw new Error(
      `Key chord '${token}' has multiple non-modifier keys. Separate sequential keys with spaces.`
    );
  }

  const keyToken = nonModifiers[0]!;
  let def = getKeyDefinition(keyToken);
  if (!def) {
    throw new Error(`Unknown key '${keyToken}' in chord '${token}'.`);
  }

  // Resolve explicit Shift+<unshifted> chords (e.g. 'shift+a' -> 'A', 'shift+2' -> '@')
  if (modifiers === 8 && !def.shiftRequired) {
    const shiftedChar = UNSHIFTED_TO_SHIFTED[def.key];
    if (shiftedChar && KEY_CODES[shiftedChar]) {
      def = KEY_CODES[shiftedChar];
    }
  }

  // Reject browser zoom shortcuts that aren't handled inside page content
  const primaryBit = platform === "mac" ? 4 : 2;
  if (
    (modifiers & primaryBit) === primaryBit &&
    (def.code === "Equal" || def.code === "Minus" || def.code === "Digit0")
  ) {
    throw new Error(
      `Browser zoom shortcut '${token}' is not supported. Use the 'zoom' action instead.`
    );
  }

  const effectiveMod = modifiers | (def.shiftRequired ? 8 : 0);
  const commands = getEditingCommands(def.code, effectiveMod, platform);

  return {
    type: "key",
    keyInfo: def,
    modifiers: effectiveMod,
    commands
  };
}

export function parseKeySequence(
  input: string,
  platform: "mac" | "other" = "mac"
): ParsedKeyStep[] {
  const tokens = input.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    throw new Error("Key sequence cannot be empty.");
  }

  return tokens.map((tok, i) => {
    const step = parseKeyToken(tok, platform);
    const nextTok = tokens[i + 1]?.toLowerCase();
    if (step.loneModifier && nextTok && MODIFIER_BITS[nextTok] === undefined) {
      throw new Error(
        `Modifier '${tok}' on its own does not hold for '${tokens[i + 1]}'. Join them with '+', e.g. '${tok.toLowerCase()}+${tokens[i + 1]}'.`
      );
    }
    return step;
  });
}

export function computeScaledDimensions(
  width: number,
  height: number,
  scale = 1,
  maxDimension = 1600
): { width: number; height: number; effectiveScale: number } {
  const clampedScale = Math.max(0.1, Math.min(1, scale));
  const scaledW = width * clampedScale;
  const scaledH = height * clampedScale;
  const longest = Math.max(scaledW, scaledH);
  const capRatio = longest > maxDimension ? maxDimension / longest : 1;
  return {
    width: Math.max(1, Math.round(scaledW * capRatio)),
    height: Math.max(1, Math.round(scaledH * capRatio)),
    effectiveScale: clampedScale * capRatio
  };
}

export function viewportToScreenshotCoord(
  x: number,
  y: number,
  effectiveScale: number
): [number, number] {
  return [Math.round(x * effectiveScale), Math.round(y * effectiveScale)];
}

export function screenshotToViewportCoord(
  sx: number,
  sy: number,
  effectiveScale: number
): [number, number] {
  const safeScale = effectiveScale > 0 ? effectiveScale : 1;
  return [Math.round(sx / safeScale), Math.round(sy / safeScale)];
}
