// The page document (ADR 0003): the CSP comes before every byte of the agent's
// HTML, admits only dev-hub's nonced script, and the tokens are dev-hub's.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { PAGE_BASE_CSS, pageCsp, pageDocument, safeFontStack } from "./template.ts";

const NONCE = "0123456789abcdef0123456789abcdef";
const TOKEN = "fedcba9876543210fedcba9876543210";
const doc = (html: string, tokens: Record<string, string> = {}) =>
  pageDocument({ html, tokens, dark: false, nonce: NONCE, token: TOKEN });

const HOSTILE = [
  "</head><script>alert(1)</script>",
  '<html><head><meta http-equiv="Content-Security-Policy" content="script-src *"></head>',
  "<script nonce=\"guess\">fetch('/api/verbs')</script>",
  '<img src=x onerror="alert(1)"><a href="javascript:alert(1)">x</a>',
  '<meta http-equiv="refresh" content="0;url=https://evil.example">',
  "<!--",
];

describe("pageDocument", () => {
  it("puts the CSP first in the head, before dev-hub's script and every byte of the agent's", () => {
    for (const html of HOSTILE) {
      const out = doc(html);
      const csp = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${pageCsp(NONCE)}">`;
      expect(out.startsWith(csp)).toBe(true);
      const agentAt = out.lastIndexOf(html);
      expect(agentAt).toBeGreaterThan(out.indexOf("</head><body>"));
      expect(out.indexOf(`<script nonce="${NONCE}">`)).toBeLessThan(agentAt);
    }
  });

  const directives = (csp: string) =>
    Object.fromEntries(
      csp.split("; ").map((d) => [d.slice(0, d.indexOf(" ")), d.slice(d.indexOf(" ") + 1)]),
    );
  const CLOSED = {
    "default-src": "'none'",
    "script-src": `'nonce-${NONCE}'`,
    "style-src": "'unsafe-inline'",
    "img-src": "data:",
    "font-src": "data:",
    "connect-src": "'none'",
    "frame-src": "'none'",
    "child-src": "'none'",
    "worker-src": "'none'",
    "object-src": "'none'",
    "media-src": "'none'",
    "manifest-src": "'none'",
    "base-uri": "'none'",
    "form-action": "'none'",
  };

  it("with a page's files, admits images and media from dev-hub's files route alone (T-98)", () => {
    expect(directives(pageCsp(NONCE, "http://localhost:5280"))).toEqual({
      ...CLOSED,
      "img-src": "data: http://localhost:5280/api/files/",
      "media-src": "http://localhost:5280/api/files/",
    });
    // Only dev-hub's own loopback name and a port: nothing a page could widen the policy with.
    for (const bad of [
      "http://127.0.0.1:5280",
      "https://localhost",
      "http://localhost:1; script-src *",
    ]) {
      expect(() => pageCsp(NONCE, bad)).toThrow();
    }
  });

  it("admits only the nonced script and loads nothing from anywhere", () => {
    const policy = directives(pageCsp(NONCE));
    expect(policy).toEqual({
      "default-src": "'none'",
      "script-src": `'nonce-${NONCE}'`,
      "style-src": "'unsafe-inline'",
      "img-src": "data:",
      "font-src": "data:",
      "connect-src": "'none'",
      "frame-src": "'none'",
      "child-src": "'none'",
      "worker-src": "'none'",
      "object-src": "'none'",
      "media-src": "'none'",
      "manifest-src": "'none'",
      "base-uri": "'none'",
      "form-action": "'none'",
    });
  });

  it("carries the nonce only on dev-hub's script, and the token only in it", () => {
    const out = doc(HOSTILE.join(""));
    expect(out.split(NONCE)).toHaveLength(3); // the policy and dev-hub's script tag
    const script = out.slice(out.indexOf(`<script nonce="${NONCE}">`), out.indexOf("</script>"));
    expect(out.split(TOKEN).length - 1).toBe(script.split(TOKEN).length - 1);
  });

  it("measures sections only under dev-hub's attribute, and keeps the CSP and one script", () => {
    const attr = "data-dh-section-0123abcd";
    const out = pageDocument({
      html: "<h2>x</h2>",
      tokens: {},
      dark: false,
      nonce: NONCE,
      token: TOKEN,
      sectionAttr: attr,
    });
    expect(out.indexOf("Content-Security-Policy")).toBeLessThan(out.indexOf("<script"));
    expect(out.match(/<script/g)).toHaveLength(1);
    expect(out).toContain(`qsa.call(document, "[${attr}]")`);
    expect(doc("<h2>x</h2>")).not.toContain("qsa.call");
    for (const bad of ['data-dh-section-x"]', "onload", "data-dh-section"]) {
      expect(() =>
        pageDocument({
          html: "",
          tokens: {},
          dark: false,
          nonce: NONCE,
          token: TOKEN,
          sectionAttr: bad,
        }),
      ).toThrow("section attribute");
    }
  });

  it("refuses a nonce or token that isn't random hex", () => {
    expect(() =>
      pageDocument({ html: "", tokens: {}, dark: false, nonce: "'x'", token: TOKEN }),
    ).toThrow("random hex");
    expect(() =>
      pageDocument({ html: "", tokens: {}, dark: false, nonce: NONCE, token: 'a"' }),
    ).toThrow("random hex");
  });

  it("inlines dev-hub's tokens and drops a value that isn't plain CSS", () => {
    const out = doc("", {
      background: "oklch(1 0 0)",
      border: "oklch(1 0 0 / 10%)",
      foreground: "red; } body { background: url(https://evil.example)",
      unknown: "blue",
    });
    expect(out).toContain("--background: oklch(1 0 0);");
    expect(out).toContain("--border: oklch(1 0 0 / 10%);");
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("--unknown");
    expect(out).toContain("color-scheme: light");
    expect(
      pageDocument({ html: "", tokens: {}, dark: true, nonce: NONCE, token: TOKEN }),
    ).toContain("color-scheme: dark");
  });
});

describe("the appearance in a page (docs/specs/appearance.md 6)", () => {
  it("takes font stacks of quoted names and keywords, and drops anything else whole", () => {
    expect(safeFontStack('"Avenir Next", ui-sans-serif, system-ui, sans-serif')).toBe(
      '"Avenir Next", ui-sans-serif, system-ui, sans-serif',
    );
    for (const bad of [
      '"A"; } body { display: none',
      "url(x), sans-serif",
      '"A\\"B", serif',
      "'Single', serif",
      '"</style>", serif',
    ]) {
      expect(safeFontStack(bad), bad).toBe("");
    }
  });

  it("writes fonts, radius and the app's text size, and keeps today's look without them", () => {
    const out = pageDocument({
      html: "",
      tokens: {
        "font-sans": '"Avenir Next", sans-serif',
        "font-mono": "url(evil)",
        radius: "0.25rem",
        "root-size": "14px",
      },
      dark: false,
      nonce: NONCE,
      token: TOKEN,
    });
    expect(out).toContain('--font-sans: "Avenir Next", sans-serif;');
    expect(out).not.toContain("evil");
    expect(out).toContain("--radius: 0.25rem;");
    expect(out).toContain("font-size: 14px;");
    expect(doc("", {})).not.toMatch(/:root \{[^}]*font-size/);
    expect(doc("", {})).toContain("var(--font-sans, ui-sans-serif, system-ui, sans-serif)");
  });

  it("keeps the app's system stack, which starts with a vendor keyword", () => {
    const stack = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    expect(safeFontStack(stack)).toBe(stack);
  });

  it("drops a root size that isn't one, and writes the heading and chart tokens", () => {
    const out = doc("", {
      "root-size": "16px; } body{",
      "font-weight-semibold": "700",
      "chart-1": "oklch(0.6 0.2 40)",
      "font-heading": '"Georgia", serif',
    });
    expect(out).not.toContain("body{");
    expect(out).toContain("--font-weight-semibold: 700;");
    expect(out).toContain("--chart-1: oklch(0.6 0.2 40);");
    expect(out).toContain('--font-heading: "Georgia", serif;');
  });
});

describe("bundled fonts in a page (docs/specs/appearance.md 4)", () => {
  const data = "data:font/woff2;base64,d09GMgABAAAAA==";
  const withFonts = (fonts: { family: string; weight: string; data: string }[]) =>
    pageDocument({ html: "", tokens: {}, dark: false, nonce: NONCE, token: TOKEN, fonts });

  it("embeds dev-hub's own fonts as data: faces, which the CSP allows", () => {
    const out = withFonts([{ family: "dev-hub Inter", weight: "100 900", data }]);
    expect(out).toContain(
      `@font-face { font-family: "dev-hub Inter"; src: url(${data}) format("woff2"); font-weight: 100 900; font-display: swap; }`,
    );
    expect(out).toContain("font-src data:");
  });

  it("drops a face whose family, weight or data isn't one dev-hub makes", () => {
    const out = withFonts([
      { family: "Evil", weight: "400", data },
      { family: 'dev-hub X"; } body {', weight: "400", data },
      { family: "dev-hub Inter", weight: "400; }", data },
      { family: "dev-hub Inter", weight: "400", data: "https://example.com/x.woff2" },
      { family: "dev-hub Inter", weight: "400", data: "data:font/woff2;base64,AA==)}" },
    ]);
    expect(out).not.toContain("@font-face");
  });
});

describe("the page's width (T-91)", () => {
  const rule = (selector: string) =>
    new RegExp(`(?:^|\\n)${selector} \\{([^}]*)\\}`).exec(PAGE_BASE_CSS)?.[1] ?? "";

  it("fills the pane, and offers the app's centred column only to a page that asks", () => {
    expect(rule("body")).not.toMatch(/max-width/);
    // The app's one content width (T-80).
    const theme = readFileSync(join(import.meta.dirname, "../../core/ui/theme.css"), "utf8");
    const width = /--container-content: ([^;]+);/.exec(theme)?.[1];
    expect(width).toBeTruthy();
    expect(rule("\\.narrow")).toContain(`max-width: ${width};`);
    expect(rule("\\.narrow")).toMatch(/margin-inline: auto;/);
  });

  it("scrolls a table too wide for the pane inside itself, breaking no word", () => {
    for (const declaration of ["display: block;", "max-width: 100%;", "overflow-x: auto;"]) {
      expect(rule("table")).toContain(declaration);
    }
    expect(rule("th, td")).toMatch(/overflow-wrap: break-word;/);
  });

  it("shrinks an image or video wider than the pane to fit it (T-98)", () => {
    expect(rule("img, svg, video")).toMatch(/max-width: 100%;.*height: auto;/);
  });

  it("measures sections again when the frame's width changes", () => {
    expect(doc("<h2>x</h2>")).toMatch(/\.observe\(document\.body\);[^)]*\.observe\(root\)/);
  });
});
