const SVG_NS = "http://www.w3.org/2000/svg";

export type IconName =
  | "settings"
  | "refresh"
  | "camera"
  | "stop"
  | "play"
  | "search"
  | "copy"
  | "check"
  | "trash"
  | "plus"
  | "record"
  | "tabs"
  | "terminal"
  | "network"
  | "dialog"
  | "shield"
  | "bridge"
  | "eye"
  | "clock"
  | "download"
  | "chevronDown"
  | "close"
  | "sliders"
  | "code";

const ICON_PATHS: Record<IconName, string[]> = {
  settings: [
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
    "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1Z"
  ],
  refresh: [
    "M21 12a9 9 0 0 1-15.3 6.36L3 16",
    "M3 12a9 9 0 0 1 15.3-6.36L21 8",
    "M21 3v5h-5",
    "M3 21v-5h5"
  ],
  camera: [
    "M4 7a2 2 0 0 1 2-2h2l1.5-2h5L16 5h2a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7Z",
    "M12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"
  ],
  stop: ["M6 6h12v12H6z"],
  play: ["M6 4l14 8-14 8V4Z"],
  search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z", "M21 21l-4.35-4.35"],
  copy: [
    "M9 9h11v11H9z",
    "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"
  ],
  check: ["M5 12.5l4.5 4.5L19 7"],
  trash: [
    "M3 6h18",
    "M8 6V4h8v2",
    "M6 6l1 14h10l1-14"
  ],
  plus: ["M12 5v14", "M5 12h14"],
  record: ["M12 12m-6 0a6 6 0 1 0 12 0a6 6 0 1 0-12 0"],
  tabs: [
    "M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z",
    "M3 9h18",
    "M9 5v4"
  ],
  terminal: ["M4 17l6-5-6-5", "M12 19h8"],
  network: [
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
    "M3.6 9h16.8",
    "M3.6 15h16.8",
    "M12 3a14 14 0 0 1 0 18",
    "M12 3a14 14 0 0 0 0 18"
  ],
  dialog: [
    "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4V6Z"
  ],
  shield: [
    "M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3Z"
  ],
  bridge: [
    "M8 7l-5 5 5 5",
    "M16 7l5 5-5 5",
    "M13.5 5l-3 14"
  ],
  eye: [
    "M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z",
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"
  ],
  clock: [
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z",
    "M12 7v5l3.5 2"
  ],
  download: [
    "M12 4v11",
    "M7.5 11.5L12 16l4.5-4.5",
    "M4 19h16"
  ],
  chevronDown: ["M6 9l6 6 6-6"],
  close: ["M6 6l12 12", "M18 6L6 18"],
  sliders: [
    "M4 7h16",
    "M4 12h16",
    "M4 17h16",
    "M9 5v4",
    "M15 10v4",
    "M10 15v4"
  ],
  code: ["M8 8l-4 4 4 4", "M16 8l4 4-4 4", "M14 5l-4 14"]
};

export function icon(name: IconName, size = 14): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  for (const d of ICON_PATHS[name]) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    if (name === "stop" || name === "play" || name === "record") {
      p.setAttribute("fill", "currentColor");
      p.setAttribute("stroke", "none");
    }
    svg.appendChild(p);
  }
  return svg;
}

export function brandLogoSvg(size = 24): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 128 128");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");

  const bg = document.createElementNS(SVG_NS, "rect");
  bg.setAttribute("x", "6");
  bg.setAttribute("y", "6");
  bg.setAttribute("width", "116");
  bg.setAttribute("height", "116");
  bg.setAttribute("rx", "28");
  bg.setAttribute("fill", "#090C10");
  bg.setAttribute("stroke", "#00F0FF");
  bg.setAttribute("stroke-opacity", "0.28");
  bg.setAttribute("stroke-width", "2");

  const frame1 = document.createElementNS(SVG_NS, "path");
  frame1.setAttribute("d", "M34 52V40C34 35.6 37.6 32 42 32H86C90.4 32 94 35.6 94 40V58");
  frame1.setAttribute("stroke", "#ECF6F9");
  frame1.setAttribute("stroke-width", "8");
  frame1.setAttribute("stroke-linecap", "round");

  const frame2 = document.createElementNS(SVG_NS, "path");
  frame2.setAttribute("d", "M34 62V86C34 90.4 37.6 94 42 94H56");
  frame2.setAttribute("stroke", "#ECF6F9");
  frame2.setAttribute("stroke-width", "8");
  frame2.setAttribute("stroke-linecap", "round");

  const pointer = document.createElementNS(SVG_NS, "path");
  pointer.setAttribute("d", "M62 56L99 71.5L81.5 78.5L74.5 96L62 56Z");
  pointer.setAttribute("fill", "#00F0FF");

  svg.append(bg, frame1, frame2, pointer);
  return svg;
}
