import { describe, expect, it } from "vitest";
import { compileRecordedEventsToSteps, type RecordedWorkflowEvent } from "@browsme/shared";

describe("Workflow recorder step compiler", () => {
  it("merges consecutive inputs, drops redundant pre-input click, and masks passwords", () => {
    const events: RecordedWorkflowEvent[] = [
      { id: "1", kind: "navigate", timestamp: 1, url: "https://example.com/login" },
      { id: "2", kind: "click", timestamp: 2, ref: "ref_1", coordinate: [100, 120] },
      { id: "3", kind: "input", timestamp: 3, ref: "ref_1", value: "alice" },
      { id: "4", kind: "input", timestamp: 4, ref: "ref_1", value: "alice@example.com" },
      { id: "5", kind: "click", timestamp: 5, ref: "ref_2", coordinate: [100, 180] },
      {
        id: "6",
        kind: "input",
        timestamp: 6,
        ref: "ref_2",
        value: "super-secret-password",
        isPassword: true
      },
      { id: "7", kind: "select", timestamp: 7, selector: "#role", value: "admin" },
      { id: "8", kind: "key", timestamp: 8, key: "Enter" }
    ];

    const steps = compileRecordedEventsToSteps(events);
    expect(steps).toHaveLength(5);
    expect(steps[0]).toMatchObject({ tool: "navigate", args: { url: "https://example.com/login" } });
    expect(steps[1]).toMatchObject({
      tool: "form_input",
      args: { ref: "ref_1", value: "alice@example.com" }
    });
    expect(steps[2]).toMatchObject({
      tool: "form_input",
      args: { ref: "ref_2", value: "{{password}}" }
    });
    expect(steps[3]?.tool).toBe("javascript_tool");
    expect(steps[4]).toMatchObject({ tool: "computer", args: { action: "key", text: "Enter" } });
  });

  it("replays by durable selector/coordinate instead of page-scoped refs", () => {
    const steps = compileRecordedEventsToSteps([
      { id: "1", kind: "click", timestamp: 1, ref: "ref_9", selector: "#go", coordinate: [10, 20] },
      { id: "2", kind: "input", timestamp: 2, ref: "ref_3", selector: "#email", value: "a@b.co" },
      { id: "3", kind: "input", timestamp: 3, ref: "ref_4", selector: "#agree", value: true }
    ]);
    expect(steps[0]).toMatchObject({ tool: "computer", args: { action: "left_click", coordinate: [10, 20] } });
    expect(steps[1]?.tool).toBe("javascript_tool");
    expect(String(steps[1]?.args.text)).toContain('"#email"');
    expect(String(steps[2]?.args.text)).toContain("el.click()");
    expect(String(steps[2]?.args.text)).not.toContain("el.value = true");
  });

  it("compiles clicks to selector+coordinate, scroll gestures and file uploads", () => {
    const steps = compileRecordedEventsToSteps([
      { id: "1", kind: "click", timestamp: 1, selector: "#buy", coordinate: [5, 6] },
      { id: "2", kind: "scroll", timestamp: 2, scrollPosition: [0, 300] },
      { id: "3", kind: "scroll", timestamp: 3, scrollPosition: [0, 720] },
      { id: "4", kind: "upload", timestamp: 4, selector: "#avatar", fileCount: 1 }
    ]);
    expect(steps).toHaveLength(3);
    expect(steps[0]).toMatchObject({ tool: "computer", args: { action: "left_click", selector: "#buy", coordinate: [5, 6] } });
    expect(steps[1]).toMatchObject({ tool: "computer", args: { action: "scroll", scroll_direction: "down", scroll_amount: 6 } });
    expect(steps[2]).toMatchObject({ tool: "file_upload", args: { selector: "#avatar", paths: ["{{file_path}}"] } });
  });
});
