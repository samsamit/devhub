// @vitest-environment happy-dom
// CodeExcerpt (docs/specs/mentions.md 5, context-picker.md 4): a file's lines
// with the cited range marked, an excerpt around it with a Whole file toggle,
// and a gutter and native selection that pick whole lines.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { LineRange } from "../../mentions.ts";
import { CodeExcerpt } from "./PatchView.tsx";

const text = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

function Harness({
  range,
  start = range ?? null,
  onSelect,
  source = text,
}: {
  range?: LineRange;
  start?: LineRange | null;
  onSelect?: (r: LineRange | null) => void;
  source?: string;
}) {
  const [selection, setSelection] = useState<LineRange | null>(start);
  return (
    <CodeExcerpt
      text={source}
      language="txt"
      range={range}
      selection={selection}
      onSelect={(r) => {
        setSelection(r);
        onSelect?.(r);
      }}
    />
  );
}

const shown = (root: HTMLElement) =>
  [...root.querySelectorAll("[data-line]")].map((el) => Number(el.getAttribute("data-line")));
const gutter = (root: HTMLElement, n: number) =>
  root.querySelector<HTMLElement>(`[data-line="${n}"] [data-gutter]`)!;
const selected = (root: HTMLElement) =>
  [...root.querySelectorAll("[data-selected]")].map((el) => Number(el.getAttribute("data-line")));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the excerpt", () => {
  it("shows the cited range with 5 lines around it, and a Whole file toggle", () => {
    const { container } = render(<Harness range={{ from: 20, to: 24 }} />);
    expect(shown(container)[0]).toBe(15);
    expect(shown(container).at(-1)).toBe(29);
    fireEvent.click(screen.getByRole("button", { name: "Whole file" }));
    expect(shown(container)).toHaveLength(80);
    // The cited lines stay marked, and the toggle goes back.
    expect(container.querySelectorAll("[data-cited]")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Show excerpt" }));
    expect(shown(container)).toHaveLength(15);
  });

  it("stops at the file's ends", () => {
    const { container } = render(<Harness range={{ from: 2, to: 79 }} />);
    expect(shown(container)[0]).toBe(1);
    expect(shown(container).at(-1)).toBe(80);
  });

  it("is the whole file, with no toggle, when nothing is cited", () => {
    const { container } = render(<Harness />);
    expect(shown(container)).toHaveLength(80);
    expect(screen.queryByRole("button", { name: "Whole file" })).toBeNull();
  });

  it("keeps a range past the end in view", () => {
    const { container } = render(<Harness range={{ from: 100, to: 120 }} />);
    expect(shown(container).at(-1)).toBe(80);
    expect(container.querySelectorAll("[data-cited]")).toHaveLength(0);
  });

  it("marks the cited lines with a bar and a tint, apart from the selection", () => {
    const { container } = render(
      <Harness range={{ from: 20, to: 22 }} start={{ from: 21, to: 21 }} />,
    );
    expect(container.querySelector('[data-line="20"]')!.className).toContain("border-primary");
    expect(selected(container)).toEqual([21]);
  });

  it("shows hidden characters as marks", () => {
    const { container } = render(<Harness source={"ok‮evil\nnext\n"} />);
    expect(container.textContent).toContain("ok⟨U+202E⟩evil");
  });
});

describe("the gutter", () => {
  it("has a cell for each line that selects it on a click", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    const cell = gutter(container, 18);
    expect(cell.textContent).toBe("18");
    expect(cell.className).toMatch(/select-none/);
    expect(cell.className).toMatch(/cursor-pointer/);
    expect(cell.className).toMatch(/tabular-nums/);
    fireEvent.click(cell);
    expect(seen).toHaveBeenLastCalledWith({ from: 18, to: 18 });
    expect(selected(container)).toEqual([18]);
  });

  it("extends the selection from the first click on a shift-click, either way", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    fireEvent.click(gutter(container, 22));
    fireEvent.click(gutter(container, 26), { shiftKey: true });
    expect(seen).toHaveBeenLastCalledWith({ from: 22, to: 26 });
    fireEvent.click(gutter(container, 17), { shiftKey: true });
    expect(seen).toHaveBeenLastCalledWith({ from: 17, to: 22 });
  });

  it("extends from the cited range when nothing was clicked yet", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    fireEvent.click(gutter(container, 27), { shiftKey: true });
    expect(seen).toHaveBeenLastCalledWith({ from: 20, to: 27 });
  });

  it("keeps a press from starting a text selection", () => {
    const { container } = render(<Harness range={{ from: 20, to: 24 }} />);
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, shiftKey: true });
    gutter(container, 20).dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });
});

describe("a native text selection", () => {
  const fake = (ranges: Partial<Range>[]) =>
    vi.spyOn(window, "getSelection").mockReturnValue({
      rangeCount: ranges.length,
      getRangeAt: (i: number) => ranges[i],
    } as unknown as Selection);
  const code = (root: HTMLElement, n: number) =>
    root.querySelector(`[data-line="${n}"] [data-code]`)!.firstChild!;
  const inside = (c: HTMLElement, a: number, ao: number, b: number, bo: number) => ({
    collapsed: false,
    startContainer: code(c, a),
    startOffset: ao,
    endContainer: code(c, b),
    endOffset: bo,
  });

  it("maps to the whole lines it touches, and leaves the selection as it is", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    const set = vi.spyOn(window, "getSelection");
    fake([inside(container, 18, 2, 21, 3)]);
    const pre = container.querySelector("pre")!;
    fireEvent.mouseDown(pre);
    fireEvent.mouseUp(pre);
    expect(seen).toHaveBeenLastCalledWith({ from: 18, to: 21 });
    // Only read: nothing asks to change it.
    expect(set).toHaveBeenCalled();
  });

  it("reads on keyup too (a keyboard selection)", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    fake([inside(container, 22, 0, 22, 7)]);
    fireEvent.keyUp(container.querySelector("pre")!, { key: "ArrowRight", shiftKey: true });
    expect(seen).toHaveBeenLastCalledWith({ from: 22, to: 22 });
  });

  it("reads every range of the selection (Firefox keeps several)", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    fake([inside(container, 17, 1, 17, 3), inside(container, 25, 0, 27, 2)]);
    fireEvent.mouseDown(container.querySelector("pre")!);
    fireEvent.mouseUp(document.body);
    expect(seen).toHaveBeenLastCalledWith({ from: 17, to: 27 });
  });

  it("leaves out a last line the selection only reaches the start of", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    fake([inside(container, 18, 0, 21, 0)]);
    fireEvent.mouseDown(container.querySelector("pre")!);
    fireEvent.mouseUp(container.querySelector("pre")!);
    expect(seen).toHaveBeenLastCalledWith({ from: 18, to: 20 });
  });

  it("ignores a collapsed caret and a selection outside the code", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    fake([{ ...inside(container, 18, 1, 18, 1), collapsed: true }]);
    fireEvent.mouseDown(container.querySelector("pre")!);
    fireEvent.mouseUp(container.querySelector("pre")!);
    fake([
      {
        collapsed: false,
        startContainer: document.body,
        startOffset: 0,
        endContainer: document.body,
        endOffset: 1,
      },
    ]);
    fireEvent.mouseDown(container.querySelector("pre")!);
    fireEvent.mouseUp(container.querySelector("pre")!);
    expect(seen).not.toHaveBeenCalled();
  });

  it("is not read again by a press elsewhere (Clear must clear), or one on the gutter", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    fake([inside(container, 18, 2, 21, 3)]);
    fireEvent.mouseDown(document.body);
    fireEvent.mouseUp(document.body);
    fireEvent.mouseDown(gutter(container, 26));
    fireEvent.mouseUp(gutter(container, 26));
    expect(seen).not.toHaveBeenCalled();
  });

  it("leaves the marked lines alone when only a word of one line is selected", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    fake([inside(container, 22, 1, 22, 4)]);
    fireEvent.mouseDown(container.querySelector("pre")!);
    fireEvent.mouseUp(container.querySelector("pre")!);
    expect(seen).not.toHaveBeenCalled();
  });

  it("does not read a selection again once a gutter click chose lines instead", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    fake([inside(container, 18, 0, 20, 7)]);
    const pre = container.querySelector("pre")!;
    fireEvent.mouseDown(pre);
    fireEvent.mouseUp(pre);
    expect(seen).toHaveBeenLastCalledWith({ from: 18, to: 20 });
    fireEvent.click(gutter(container, 27));
    expect(seen).toHaveBeenLastCalledWith({ from: 27, to: 27 });
    // An arrow key or Cmd+C leaves the old selection where it was.
    fireEvent.keyUp(pre, { key: "ArrowDown" });
    fireEvent.keyUp(pre, { key: "c", metaKey: true });
    expect(seen).toHaveBeenLastCalledWith({ from: 27, to: 27 });
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("runs a drag that ends outside the code to the last or first line shown", () => {
    const seen = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} onSelect={seen} />);
    const after = document.createElement("p");
    after.textContent = "the bar";
    document.body.append(after);
    const before = document.createElement("p");
    before.textContent = "the header";
    document.body.prepend(before);
    const pre = container.querySelector("pre")!;
    fake([{ ...inside(container, 22, 0, 22, 0), endContainer: after.firstChild!, endOffset: 3 }]);
    fireEvent.mouseDown(pre);
    fireEvent.mouseUp(after);
    expect(seen).toHaveBeenLastCalledWith({ from: 22, to: 29 });
    fake([
      { ...inside(container, 22, 0, 22, 3), startContainer: before.firstChild!, startOffset: 2 },
    ]);
    fireEvent.mouseDown(pre);
    fireEvent.mouseUp(before);
    expect(seen).toHaveBeenLastCalledWith({ from: 15, to: 22 });
    // Both ends outside on one side is no selection of the code.
    seen.mockClear();
    fake([
      {
        collapsed: false,
        startContainer: after.firstChild!,
        startOffset: 0,
        endContainer: after.firstChild!,
        endOffset: 3,
      },
    ]);
    fireEvent.mouseDown(pre);
    fireEvent.mouseUp(after);
    expect(seen).not.toHaveBeenCalled();
    after.remove();
    before.remove();
  });

  it("never changes the page's own selection", () => {
    const removeAllRanges = vi.fn();
    const addRange = vi.fn();
    const { container } = render(<Harness range={{ from: 20, to: 24 }} />);
    vi.spyOn(window, "getSelection").mockReturnValue({
      rangeCount: 1,
      getRangeAt: () => inside(container, 18, 0, 21, 7),
      removeAllRanges,
      addRange,
      collapse: removeAllRanges,
      empty: removeAllRanges,
    } as unknown as Selection);
    const pre = container.querySelector("pre")!;
    fireEvent.mouseDown(pre);
    fireEvent.mouseUp(pre);
    fireEvent.click(gutter(container, 17));
    expect(removeAllRanges).not.toHaveBeenCalled();
    expect(addRange).not.toHaveBeenCalled();
  });
});

describe("what a line shows", () => {
  it("marks selected lines apart from the cited ones with a bar as well as a tint", () => {
    const { container } = render(
      <Harness range={{ from: 20, to: 22 }} start={{ from: 25, to: 26 }} />,
    );
    const line = container.querySelector('[data-line="25"]')!;
    expect(line.className).toContain("border-primary/60");
    expect(line.className).toContain("bg-primary/15");
  });

  it("gives the gutter room to hit", () => {
    const { container } = render(<Harness />);
    expect(gutter(container, 3).className).toContain("px-1");
    expect(gutter(container, 3).className).toContain("self-stretch");
  });

  it("fits a short file instead of filling its box", () => {
    const { container } = render(<Harness source={"a\nb\n"} />);
    expect(container.querySelector('[data-slot="code-block"]')!.className).not.toContain("flex-1");
    expect(container.querySelector("pre")!.className).not.toContain("h-full");
  });
});

describe("marks and sparse lines (T-64)", () => {
  it("marks added and removed lines with a sign, a tint and words for screen readers", () => {
    const { container } = render(
      <CodeExcerpt
        text={text}
        language="txt"
        selection={null}
        onSelect={() => {}}
        marks={{ 2: "added", 3: "removed" }}
      />,
    );
    const line = (n: number) => container.querySelector(`[data-line="${n}"]`)!;
    expect(line(2).getAttribute("data-mark")).toBe("added");
    expect(line(2).textContent).toContain("+");
    expect(line(2).textContent).toContain("Added: ");
    expect(line(3).getAttribute("data-mark")).toBe("removed");
    expect(line(3).textContent).toContain("−");
    expect(line(4).getAttribute("data-mark")).toBeNull();
    // The sign isn't part of the code text a selection copies.
    expect(line(2).querySelector("[data-code]")!.textContent).not.toContain("+");
  });

  it("shows only the lines it is given, with a gap between runs and none for lines not asked", () => {
    const sparse = [1, 2, 3, 9, 10].map((line) => ({ line, text: `old ${line}` }));
    const { container } = render(
      <CodeExcerpt language="txt" selection={null} onSelect={() => {}} sparse={sparse} />,
    );
    expect(shown(container)).toEqual([1, 2, 3, 9, 10]);
    expect(container.querySelectorAll("[data-gap]")).toHaveLength(1);
    expect(container.querySelector("[data-gap]")!.textContent).toContain("⋯");
    expect(container.querySelector('[data-line="9"] [data-code]')!.textContent).toBe("old 9");
  });

  it("builds nothing for the lines between: a line 500,000 costs no blank text", () => {
    const sparse = [
      { line: 3, text: "a" },
      { line: 500_000, text: "b" },
    ];
    const { container } = render(
      <CodeExcerpt language="txt" selection={null} onSelect={() => {}} sparse={sparse} />,
    );
    expect(shown(container)).toEqual([3, 500000]);
  });

  it("counts the lines shown in a sparse excerpt, and starts with a gap when the first isn't the excerpt's", () => {
    const sparse = [20, 21, 22, 40, 41].map((line) => ({ line, text: `l ${line}` }));
    const { container } = render(
      <CodeExcerpt
        language="txt"
        selection={null}
        onSelect={() => {}}
        sparse={sparse}
        range={{ from: 21, to: 21 }}
      />,
    );
    // 21 ± 5 is 16 to 26: 20, 21 and 22 are there; the first shown line isn't 16.
    expect(shown(container)).toEqual([20, 21, 22]);
    expect(container.textContent).toContain("Lines 16–26: 3 shown");
    const first = container.querySelector("[data-gap]")!;
    expect(first.nextElementSibling!.getAttribute("data-line")).toBe("20");
  });

  it("keeps a changed line's tint when it is cited or chosen, and shows both as an overlay", () => {
    const { container } = render(
      <CodeExcerpt
        text={text}
        language="txt"
        selection={{ from: 3, to: 4 }}
        onSelect={() => {}}
        range={{ from: 2, to: 3 }}
        marks={{ 2: "added", 3: "removed", 8: "added" }}
      />,
    );
    const cls = (n: number) => container.querySelector(`[data-line="${n}"]`)!.className;
    expect(cls(2)).toContain("bg-diff-added");
    expect(cls(2)).toContain("box-shadow");
    expect(cls(3)).toContain("bg-diff-removed");
    expect(cls(3)).toContain("border-primary");
    expect(cls(8)).toContain("bg-diff-added");
    expect(cls(8)).not.toContain("box-shadow");
    // Unmarked lines keep the earlier look.
    expect(cls(4)).toContain("bg-primary/15");
    expect(cls(4)).not.toContain("bg-diff");
    // The sign is coloured by the change.
    expect(container.querySelector('[data-line="2"] span[aria-hidden]')!.className).toContain(
      "text-diff-added-foreground",
    );
  });

  it("colours a changed line's code with the diff mix, an unchanged line's as it is", async () => {
    const { container } = render(
      <CodeExcerpt
        text={"const a = 1;\nconst b = 2;"}
        language="typescript"
        selection={null}
        onSelect={() => {}}
        marks={{ 1: "added" }}
      />,
    );
    await waitFor(() =>
      expect(container.querySelector('[data-line="2"] [data-code] span[style]')).not.toBeNull(),
    );
    const tokens = (n: number) => [
      ...container.querySelectorAll(`[data-line="${n}"] [data-code] span[style]`),
    ];
    expect(tokens(1).length).toBeGreaterThan(0);
    for (const t of tokens(1)) {
      expect(t.className).toContain("color-mix(in_oklab,var(--token");
      expect((t as HTMLElement).style.color).toBe("");
    }
    for (const t of tokens(2)) expect(t.className).not.toContain("color-mix");
  });
});
