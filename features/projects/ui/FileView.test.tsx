// @vitest-environment happy-dom
// The file preview with lines cited (docs/specs/mentions.md 5): the range is
// marked by a bar and a tint, the header names it, and a range past the end
// of the file shows what exists with a note.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { FileView } from "./FileView.tsx";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: () => () => {},
}));

const text = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join("\n");

const show = async (params: Record<string, string>) => {
  callVerb.mockImplementation(async (name: string) =>
    name === "projects.readFile"
      ? { path: "a.ts", absolute: "/w/a.ts", size: 700, text, truncated: false, binary: false }
      : name === "projects.editor"
        ? { editor: null }
        : { projects: [] },
  );
  const view = render(
    <FileView params={{ project: "p1", path: "src/a.ts", ...params }} pane="right" />,
  );
  await vi.waitFor(() => expect(view.container.querySelector("[data-line]")).not.toBeNull());
  return view;
};

const cited = (root: HTMLElement) =>
  [...root.querySelectorAll("[data-cited]")].map((el) => Number(el.getAttribute("data-line")));

describe("the file preview's cited lines", () => {
  afterEach(() => {
    cleanup();
    callVerb.mockReset();
  });

  it("marks every line of a range, with a bar and words for screen readers", async () => {
    const { container } = await show({ from: "10", to: "24" });
    expect(cited(container)).toEqual(Array.from({ length: 15 }, (_, i) => i + 10));
    const first = container.querySelector('[data-line="10"]')!;
    expect(first.className).toContain("border-primary");
    expect(first.textContent).toContain("Cited");
    expect(container.querySelector('[data-line="9"]')!.className).not.toContain("border-primary");
    expect(screen.getByRole("heading").textContent).toBe("src/a.ts:10–24");
  });

  it("still reads a single `line` param", async () => {
    const { container } = await show({ line: "7" });
    expect(cited(container)).toEqual([7]);
    expect(screen.getByRole("heading").textContent).toBe("src/a.ts:7");
  });

  it("marks nothing without a range", async () => {
    const { container } = await show({});
    expect(cited(container)).toEqual([]);
  });

  it("shows what exists when the range runs past the end, with a note", async () => {
    const { container } = await show({ from: "75", to: "90" });
    expect(cited(container)).toEqual([75, 76, 77, 78, 79, 80]);
    expect(container.textContent).toContain("The file has 80 lines, so lines 81–90 aren't in it.");
  });

  it("notes a range that starts past the end", async () => {
    const { container } = await show({ from: "100", to: "120" });
    expect(cited(container)).toEqual([]);
    expect(container.textContent).toContain("The file has 80 lines, so lines 100–120 aren't");
  });

  it("names a single missing line", async () => {
    const { container } = await show({ from: "80", to: "81" });
    expect(container.textContent).toContain("so line 81 isn't in it.");
  });

  it("puts the note under the header, before the code", async () => {
    const { container } = await show({ from: "75", to: "90" });
    const note = [...container.querySelectorAll("p")].find((p) =>
      p.textContent?.includes("The file has"),
    )!;
    const code = container.querySelector("[data-line]")!;
    expect(note.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("tells screen readers where the cited lines start and end", async () => {
    const { container } = await show({ from: "10", to: "24" });
    expect(container.querySelector('[data-line="10"]')!.textContent).toContain(
      "Cited lines 10–24 start here:",
    );
    expect(container.querySelector('[data-line="24"]')!.textContent).toContain(
      "End of cited lines.",
    );
    expect(container.querySelector('[data-line="11"]')!.textContent).not.toContain("Cited");
  });

  it("tints with a light token, keeping the bar", async () => {
    const { container } = await show({ from: "10", to: "11" });
    const line = container.querySelector('[data-line="10"]')!;
    expect(line.className).toContain("bg-primary/5");
    expect(line.className).not.toContain("bg-muted");
  });
});

// The scroller: 20px lines in a 200px box.
describe("scrolling to the cited lines", () => {
  const LINE = 20;
  let box = 200;
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => box);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const n = Number(this.getAttribute("data-line"));
      const top = n ? (n - 1) * LINE : 0;
      return { top, bottom: top + (n ? LINE : box), height: n ? LINE : box } as DOMRect;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    callVerb.mockReset();
  });
  const scrollTop = (c: HTMLElement) =>
    c.querySelector<HTMLElement>('[data-slot="code-block-content"]')!.scrollTop;

  it("centres a range that fits", async () => {
    const { container } = await show({ from: "20", to: "24" });
    // Lines 20-24 span 380..480 (100px); centred in 200px: 380 - 50.
    expect(scrollTop(container)).toBe(330);
  });

  it("starts a tall range near the top, with context above", async () => {
    const { container } = await show({ from: "20", to: "60" });
    expect(scrollTop(container)).toBe(380 - 3 * LINE);
  });

  it("scrolls to the last line when the range runs past the end", async () => {
    const { container } = await show({ from: "75", to: "90" });
    // Lines 75-80 span 1480..1600 (120px): centred in 200px.
    expect(scrollTop(container)).toBe(1480 - 40);
  });

  it("scrolls to the end when the range starts past it", async () => {
    const { container } = await show({ from: "100", to: "120" });
    expect(scrollTop(container)).toBe(1580 - 90);
  });
});
