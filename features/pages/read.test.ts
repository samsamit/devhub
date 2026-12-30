// Reading a page in parts (docs/specs/pages.md 3.1): what the verb tests in
// pages.test.ts leave out: the outline's nesting and size, and a cut with no tag near.

import { describe, expect, it } from "vite-plus/test";
import { OUTLINE_CHARS, READ_MAX } from "./contract.ts";
import { outlineOf, partOf } from "./read.ts";

describe("outlineOf", () => {
  it("names the innermost section holding each one whole, not one it only overlaps", () => {
    const html =
      "<h2>Costs</h2><figure><svg><title>Load</title></svg><figcaption>Week</figcaption></figure>" +
      "<div class='card'><h2>Inside</h2></div><p>after</p>";
    expect(outlineOf(html).sections.map((s) => [s.anchor, s.in])).toEqual([
      ["costs", undefined],
      ["week", "costs"],
      ["load", "week"],
      // The card (titled by its h2) ends Costs; its h2 starts in it but runs to the page's end.
      ["inside", undefined],
      ["inside-2", undefined],
    ]);
  });

  it("drops nested sections first past its size, then the last ones, saying where to read on", () => {
    const section = (n: number) =>
      `<h2 id="s${n}">Step ${n}</h2><div class="card"><b>Card ${n}</b></div>`;
    const html = Array.from({ length: 400 }, (_, i) => section(i)).join("");
    const outline = outlineOf(html);
    expect(JSON.stringify(outline.sections).length).toBeLessThanOrEqual(OUTLINE_CHARS);
    expect(outline.sections.every((s) => s.in === undefined)).toBe(true);
    const last = outline.sections.length;
    expect(outline.more).toBe(800 - last);
    expect(outline.next).toBe(html.indexOf(`<h2 id="s${last}">`));
    expect(outlineOf(html, { from: outline.next }).sections[0]!.anchor).toBe(`s${last}`);
  });
});

describe("partOf", () => {
  it("cuts at one read when no tag starts in the read's second half", () => {
    const html = `<pre>${"x".repeat(READ_MAX * 2)}</pre>`;
    expect(partOf(html, { from: 0 })).toMatchObject({ to: READ_MAX, next: READ_MAX });
  });
});
