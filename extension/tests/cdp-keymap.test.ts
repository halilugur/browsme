import { describe, expect, it } from "vitest";
import {
  computeScaledDimensions,
  parseKeySequence,
  parseModifierString,
  screenshotToViewportCoord,
  viewportToScreenshotCoord
} from "../src/background/cdpKeymap.js";

describe("CDP keymap and coordinate scaling", () => {
  it("parses space-separated key sequences and modifier chords", () => {
    const steps = parseKeySequence("cmd+a Backspace Enter", "mac");
    expect(steps).toHaveLength(3);
    expect(steps[0]?.keyInfo?.code).toBe("KeyA");
    expect(steps[0]?.modifiers).toBe(4); // Meta on mac
    expect(steps[0]?.commands).toEqual(["selectAll"]);
    expect(steps[1]?.keyInfo?.code).toBe("Backspace");
    expect(steps[2]?.keyInfo?.code).toBe("Enter");
  });

  it("supports shift++ and ctrl+shift combinations", () => {
    const steps = parseKeySequence("ctrl+shift+tab shift++", "other");
    expect(steps[0]?.modifiers).toBe(2 | 8);
    expect(steps[0]?.keyInfo?.code).toBe("Tab");
    expect(steps[1]?.keyInfo?.key).toBe("+");
    expect(steps[1]?.modifiers).toBe(8);
  });

  it("resolves Shift+<key> chords, unmodifiedText, and NumpadEnter cleanly", () => {
    const steps = parseKeySequence("Shift+a Shift+2 Shift+- NumpadEnter _ @ ?", "mac");
    expect(steps).toHaveLength(7);

    expect(steps[0]?.keyInfo?.key).toBe("A");
    expect(steps[0]?.keyInfo?.unmodifiedText).toBe("a");
    expect(steps[0]?.modifiers).toBe(8);

    expect(steps[1]?.keyInfo?.key).toBe("@");
    expect(steps[1]?.keyInfo?.unmodifiedText).toBe("2");
    expect(steps[1]?.modifiers).toBe(8);

    expect(steps[2]?.keyInfo?.key).toBe("_");
    expect(steps[2]?.keyInfo?.unmodifiedText).toBe("-");
    expect(steps[2]?.modifiers).toBe(8);

    expect(steps[3]?.keyInfo?.code).toBe("NumpadEnter");
    expect(steps[3]?.keyInfo?.isKeypad).toBe(true);
    expect(steps[3]?.keyInfo?.text).toBe("\r");

    expect(steps[4]?.keyInfo?.key).toBe("_");
    expect(steps[5]?.keyInfo?.key).toBe("@");
    expect(steps[6]?.keyInfo?.key).toBe("?");
  });

  it("rejects browser zoom shortcuts and lone modifier mistakes", () => {
    expect(() => parseKeySequence("cmd+=", "mac")).toThrow(/zoom/i);
    expect(() => parseKeySequence("ctrl+-", "other")).toThrow(/zoom/i);
    expect(() => parseKeySequence("ctrl a", "other")).toThrow(/join them with '\+'/i);
  });

  it("parses click modifier bitmask", () => {
    expect(parseModifierString("ctrl+shift")).toBe(2 | 8);
    expect(parseModifierString("cmd+alt")).toBe(4 | 1);
    expect(parseModifierString(undefined)).toBe(0);
  });

  it("computes scaled dimensions and round-trips coordinates", () => {
    const dims = computeScaledDimensions(1440, 900, 0.5, 1600);
    expect(dims).toEqual({ width: 720, height: 450, effectiveScale: 0.5 });

    const capped = computeScaledDimensions(3200, 1800, 1, 1600);
    expect(capped).toEqual({ width: 1600, height: 900, effectiveScale: 0.5 });

    const shotPt = viewportToScreenshotCoord(300, 200, 0.5);
    expect(shotPt).toEqual([150, 100]);
    expect(screenshotToViewportCoord(shotPt[0], shotPt[1], 0.5)).toEqual([300, 200]);
  });
});
