import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { highlightCode, languageOf, loadTokenizer } from "./highlighter.tsx";

const html = (lines: React.ReactNode[] | null) =>
  renderToStaticMarkup(
    <>
      {lines?.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
    </>,
  );

describe("highlightCode", () => {
  it("colours code from the appearance's --code-* tokens", async () => {
    const out = html(await highlightCode('const greeting = "hi"; // say it', "typescript"));
    expect(out).toContain("var(--code-keyword)");
    expect(out).toContain("var(--code-string-expression)");
    expect(out).toContain("var(--code-comment)");
    expect(out).not.toContain("--code-token-");
    expect(out).not.toContain("--shiki-");
  });

  it("keeps GitHub's light and dark colours for terminal output", async () => {
    const out = html(await highlightCode("\u001b[31mred\u001b[0m", "ansi"));
    expect(out).toContain("--shiki-light");
    expect(out).toContain("--shiki-dark");
  });

  it("answers null for a language it doesn't list", async () => {
    expect(await highlightCode("x", "cobol")).toBeNull();
  });
});

describe("languageOf", () => {
  it.each([
    ["src/a.ts", "typescript"],
    ["web/App.tsx", "tsx"],
    ["lib/x.mjs", "javascript"],
    ["lib/x.cts", "typescript"],
    ["c.jsx", "jsx"],
    ["package.json", "json"],
    ["tsconfig.jsonc", "json"],
    ["a/b.css", "css"],
    ["README.md", "markdown"],
    [".github/workflows/ci.yml", "yaml"],
    ["db/0001.sql", "sql"],
    ["scripts/run.sh", "bash"],
    ["tool.py", "python"],
    ["cmd/main.go", "go"],
    ["Dockerfile", null],
    ["LICENSE", null],
    ["notes.txt", null],
    ["photo.PNG", null],
    ["src/A.TS", "typescript"],
  ])("%s → %s", (path, language) => {
    expect(languageOf(path)).toBe(language);
  });
});

describe("loadTokenizer", () => {
  it("gives tokens coloured from the --code-* tokens, continuing from a grammar state", async () => {
    const tokenizer = await loadTokenizer("typescript");
    const first = tokenizer!.tokenize("const a = 1; /* open");
    const next = tokenizer!.tokenize("still a comment */ const b = 2;", first.state);
    expect(next.lines).toHaveLength(1);
    expect(next.lines[0]![0]).toMatchObject({ color: "var(--code-comment)" });
    expect(next.lines[0]!.map((t) => t.content).join("")).toBe("still a comment */ const b = 2;");
  });

  it("answers null for a language it doesn't list, and for terminal output", async () => {
    expect(await loadTokenizer("cobol")).toBeNull();
    expect(await loadTokenizer("ansi")).toBeNull();
  });
});
