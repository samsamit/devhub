// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { PatchView, parsePatch, splitRows } from "./PatchView.tsx";
import { visible } from "../../text.ts";

afterEach(cleanup);

const PATCH = [
  "@@ -1,4 +1,5 @@ export function a() {",
  " one",
  "-two",
  "-three",
  "+TWO",
  " four",
  "+five",
  "\\ No newline at end of file",
  "@@ -20,2 +21,2 @@",
  "-x <script>alert(1)</script>",
  "+y",
  "",
].join("\n");

describe("parsePatch", () => {
  it("numbers each side from its hunk header, and keeps notes and headers", () => {
    const lines = parsePatch(PATCH);
    expect(lines.map((l) => [l.kind, "old" in l ? l.old : "", "new" in l ? l.new : ""])).toEqual([
      ["hunk", "", ""],
      ["context", 1, 1],
      ["del", 2, ""],
      ["del", 3, ""],
      ["add", "", 2],
      ["context", 4, 3],
      ["add", "", 4],
      ["note", "", ""],
      ["hunk", "", ""],
      ["del", 20, ""],
      ["add", "", 21],
    ]);
  });

  it("skips text before the first hunk and reads CRLF lines", () => {
    expect(parsePatch("diff --git a b\r\n@@ -3 +3 @@\r\n-a\r\n+b\r\n").map((l) => l.kind)).toEqual([
      "hunk",
      "del",
      "add",
    ]);
  });
});

describe("splitRows", () => {
  it("pairs a run of deletions with the additions after it; the longer run's rest stands alone", () => {
    const rows = splitRows(parsePatch(PATCH)).filter((r) => r.kind === "pair");
    const shape = rows.map((r) =>
      r.kind === "pair" ? [r.left?.text ?? null, r.right?.text ?? null] : null,
    );
    expect(shape.slice(0, 5)).toEqual([
      ["one", "one"],
      ["two", "TWO"],
      ["three", null],
      ["four", "four"],
      [null, "five"],
    ]);
  });
});

describe("split rows and marks", () => {
  it("keeps a last-line change one pair, its no-newline note after it", () => {
    const rows = splitRows(
      parsePatch(
        "@@ -3 +3 @@\n-}\n\\ No newline at end of file\n+}\n\\ No newline at end of file\n",
      ),
    );
    expect(
      rows.map((r) => (r.kind === "pair" ? `${r.left?.text}|${r.right?.text}` : r.kind)),
    ).toEqual(["hunk", "}|}", "note"]);
  });

  it("reads a hunk header without counts in the middle of a patch", () => {
    const lines = parsePatch("@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -9 +9 @@\n-x\n+y\n");
    expect(lines.at(-2)).toEqual({ kind: "del", old: 9, text: "x" });
    expect(lines.at(-1)).toEqual({ kind: "add", new: 9, text: "y" });
  });

  it("shows bidirectional and invisible characters as marks", () => {
    expect(visible("ok\u202Eevil\u200B")).toBe("ok⟨U+202E⟩evil⟨U+200B⟩");
  });
});

describe("PatchView", () => {
  it("draws text as text, with what goes under a line on its side", () => {
    const { container } = render(
      <PatchView
        patch={PATCH}
        label="Changes to a.ts"
        below={(side, line) => (side === "right" && line === 2 ? <p>thread on 2</p> : null)}
      />,
    );
    expect(screen.getByRole("table", { name: "Changes to a.ts" })).toBeTruthy();
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText(/x <script>alert\(1\)<\/script>/)).toBeTruthy();
    expect(screen.getAllByText("thread on 2")).toHaveLength(1);
    // It never scrolls on its own: lines wrap.
    expect(container.innerHTML).not.toMatch(/overflow-(x|y)?-?(auto|scroll)/);
  });

  it("marks the lines asked for, on their side, and can leave the @@ lines out", () => {
    const marked = (side: "left" | "right", line: number) => side === "right" && line === 2;
    for (const mode of ["unified", "split"] as const) {
      const { container } = render(
        <PatchView
          patch={"@@ -1,2 +1,2 @@\n a\n-b\n+c"}
          mode={mode}
          marked={marked}
          hunks={false}
        />,
      );
      expect(container.textContent).not.toContain("@@");
      const said = screen.getAllByText("Marked line.");
      expect(said.map((m) => m.parentElement!.textContent)).toEqual(["Marked line. + c"]);
      cleanup();
    }
  });

  it("splits into old and new columns, the slot under its row", () => {
    render(
      <PatchView
        patch={PATCH}
        mode="split"
        below={(side, line) => (side === "left" && line === 20 ? <p>on the old line</p> : null)}
      />,
    );
    expect(screen.getByText("on the old line")).toBeTruthy();
    expect(screen.getByText("− two")).toBeTruthy();
    expect(screen.getByText("+ TWO")).toBeTruthy();
  });

  it("colours the code by its language, the mark and the numbers left plain", async () => {
    const { container } = render(
      <PatchView
        patch={'@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = "two";\n // note\n'}
        language="typescript"
      />,
    );
    await waitFor(() =>
      expect(container.querySelector('[style*="--token: var(--code-keyword)"]')?.textContent).toBe(
        "const",
      ),
    );
    const cells = [...container.querySelectorAll('[role="cell"]')];
    // The numbers carry no colour of their own; the mark stays outside the coloured tokens.
    expect(cells[0]!.querySelector("[style]")).toBeNull();
    expect(cells[2]!.textContent).toBe("− const a = 1;");
    expect(cells[2]!.firstChild?.nodeType).toBe(Node.TEXT_NODE);
    expect(cells[2]!.firstChild?.textContent).toBe("− ");
    expect(container.innerHTML).toContain("var(--code-string-expression)");
    expect(container.innerHTML).toContain("color-mix(in_oklab");
  });

  it("stays plain text for a language it doesn't know", async () => {
    const { container } = render(<PatchView patch={PATCH} language={null} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector("[style]")).toBeNull();
  });

  it("marks hunk headers apart from the lines", () => {
    render(<PatchView patch={PATCH} />);
    const header = screen.getByText("@@ -1,4 +1,5 @@ export function a() {");
    expect(header.dataset.kind).toBe("hunk");
  });

  it("colours each column of the split view from its own side", async () => {
    // After the removed `/*`, the old side's next line is comment; the new side's is code.
    const { container } = render(
      <PatchView
        patch={"@@ -1,2 +1,1 @@\n-/*\n const a = 1;\n"}
        mode="split"
        language="typescript"
      />,
    );
    await waitFor(() => expect(container.querySelector('[style*="--token"]')).toBeTruthy());
    const code = [...container.querySelectorAll('[role="cell"]')].filter((_, i) => i % 2 === 1);
    // `-/*` stands alone on the left, then the context row's two cells.
    const [oldContext, newContext] = code.slice(-2);
    expect(oldContext!.querySelector('[style*="--code-comment"]')?.textContent).toBe(
      "const a = 1;",
    );
    expect(newContext!.querySelector('[style*="--code-keyword"]')?.textContent).toBe("const");
  });

  it("still shows hidden characters as marks in coloured code", async () => {
    const { container } = render(
      <PatchView patch={"@@ -0,0 +1 @@\n+const s = 'a\u202Eb\uFEFF';\n"} language="typescript" />,
    );
    await waitFor(() => expect(container.querySelector('[style*="--token"]')).toBeTruthy());
    expect(container.textContent).toContain("a⟨U+202E⟩b⟨U+FEFF⟩");
    expect(container.textContent).not.toMatch(/[\u202E\uFEFF]/);
  });
});
