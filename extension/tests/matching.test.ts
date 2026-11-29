import { describe, expect, it } from "vitest";
import {
  extractDomain,
  matchesUrlPattern,
  normalizeUrlPattern,
  redactSensitiveUrl,
  scoreFindNodes,
  type AccessibilityFindNode
} from "@browsme/shared";

describe("URL matching and redaction", () => {
  it("extracts lowercase hostname", () => {
    expect(extractDomain("https://Sub.Example.COM/path?a=1")).toBe("sub.example.com");
    expect(extractDomain("not-a-url")).toBe("");
  });

  it("normalizes and matches wildcard URL patterns", () => {
    expect(normalizeUrlPattern("https://www.github.com/myorg/*")).toBe("github.com/myorg/*");
    expect(normalizeUrlPattern("example.com")).toBe("example.com/*");

    expect(matchesUrlPattern("https://www.github.com/myorg/repo", "github.com/myorg/*")).toBe(true);
    expect(matchesUrlPattern("https://github.com/other/repo", "github.com/myorg/*")).toBe(false);
    expect(matchesUrlPattern("https://admin.corp.local/login", "*.corp.local/*")).toBe(true);
  });

  it("redacts sensitive query parameters without altering normal params", () => {
    const out = redactSensitiveUrl(
      "https://api.example.com/v1/items?page=2&token=secret123&api_key=abc&q=shoes"
    );
    expect(out).toContain("page=2");
    expect(out).toContain("q=shoes");
    expect(out).toContain("token=REDACTED");
    expect(out).toContain("api_key=REDACTED");
    expect(out).not.toContain("secret123");
  });
});

describe("scoreFindNodes local semantic matcher", () => {
  const fixture: AccessibilityFindNode[] = [
    {
      ref: "ref_1",
      depth: 2,
      role: "textbox",
      name: "Search products",
      placeholder: "Search for coffee, tea...",
      meta: {
        visible: true,
        inViewport: true,
        disabled: false,
        texts: { placeholder: "Search for coffee, tea...", ids: "search-input" }
      }
    },
    {
      ref: "ref_2",
      depth: 2,
      role: "button",
      name: "Sign In",
      meta: {
        visible: true,
        inViewport: true,
        disabled: false,
        texts: { text: "Sign In", ids: "login-btn" }
      }
    },
    {
      ref: "ref_3",
      depth: 3,
      role: "file-input",
      name: "",
      meta: {
        visible: false,
        inViewport: false,
        disabled: false,
        texts: { ids: "avatar-upload" }
      }
    },
    {
      ref: "ref_4",
      depth: 3,
      role: "button",
      name: "Sepete Ekle",
      meta: {
        visible: true,
        inViewport: true,
        disabled: false,
        texts: { text: "Sepete Ekle", container: "Organik Mango 500g" }
      }
    }
  ];

  it("matches search bar by role synonym and label", () => {
    const res = scoreFindNodes(fixture, "search bar");
    expect(res.matches[0]?.node.ref).toBe("ref_1");
    expect(res.matches[0]!.score).toBeGreaterThan(0.5);
  });

  it("matches login button via id and button synonym", () => {
    const res = scoreFindNodes(fixture, "login button");
    expect(res.matches[0]?.node.ref).toBe("ref_2");
  });

  it("matches file input via upload keyword", () => {
    const res = scoreFindNodes(fixture, "file upload");
    expect(res.matches[0]?.node.ref).toBe("ref_3");
  });

  it("matches Turkish product container text", () => {
    const res = scoreFindNodes(fixture, "organik mango sepete ekle");
    expect(res.matches[0]?.node.ref).toBe("ref_4");
  });

  it("prefers interactive controls over preceding labels on equal text scores", () => {
    const nodes: AccessibilityFindNode[] = [
      {
        ref: "ref_lbl",
        depth: 1,
        role: "label",
        name: "Full Name",
        meta: { visible: true, inViewport: true, disabled: false, texts: { text: "Full Name" } }
      },
      {
        ref: "ref_inp",
        depth: 1,
        role: "textbox",
        name: "Full Name",
        meta: { visible: true, inViewport: true, disabled: false, texts: { label: "Full Name" } }
      }
    ];
    const res = scoreFindNodes(nodes, "Full Name");
    expect(res.matches[0]?.node.ref).toBe("ref_inp");
  });

  it("matches non-Latin and Turkish dotless-i labels instead of stripping them", () => {
    const nodes: AccessibilityFindNode[] = [
      { ref: "ref_ru", depth: 1, role: "button", name: "Войти", meta: { visible: true, inViewport: true, disabled: false, texts: { text: "Войти" } } },
      { ref: "ref_tr", depth: 1, role: "button", name: "Kapıyı Aç", meta: { visible: true, inViewport: true, disabled: false, texts: { text: "Kapıyı Aç" } } },
      { ref: "ref_en", depth: 1, role: "button", name: "Cancel", meta: { visible: true, inViewport: true, disabled: false, texts: { text: "Cancel" } } }
    ];
    expect(scoreFindNodes(nodes, "войти").matches[0]?.node.ref).toBe("ref_ru");
    expect(scoreFindNodes(nodes, "kapıyı aç").matches[0]?.node.ref).toBe("ref_tr");
    expect(scoreFindNodes(nodes, "KAPIYI AC").matches[0]?.node.ref).toBe("ref_tr");
  });
});
