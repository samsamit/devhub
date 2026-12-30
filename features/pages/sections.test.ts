// A page's sections (docs/specs/page-context.md 4): what counts, titles,
// anchors, text, and stamping for the frame.

import { describe, expect, it } from "vite-plus/test";
import { findSections, rangeText, readSection, stampSections } from "./sections.ts";

const PAGE = `<h1>Retry plan</h1>
<p>Intro &amp; aims.</p>
<h2 class="x">Why it fails</h2>
<p>Timeouts, mostly.</p>
<table><tr><th>Cause</th><th>Count</th></tr><tr><td>Timeout</td><td>42</td></tr></table>
<figure><svg viewBox="0 0 10 10"><title>Failures by cause</title><text x="1">Timeout</text><text>42</text><g class="card"><title>inner</title></g></svg><figcaption>Failures per week</figcaption></figure>
<h2 id="next-steps">Next steps</h2>
<div class="note"><strong>Heads up</strong> retry once.</div>
<div class="grid"><div class="card"><h3>Owner</h3><p>Ana</p></div><div class="card"><h3>Owner</h3><p>Bo</p></div></div>
<span class="badge ok">done</span>
<div class="bars" aria-label="Load"><div>a</div></div>`;

describe("findSections", () => {
  it("finds h2 sections, tables, figures, charts, cards and callouts in order, not badges or svg insides", () => {
    expect(findSections(PAGE).map((s) => [s.kind, s.title, s.anchor])).toEqual([
      ["section", "Why it fails", "why-it-fails"],
      ["table", "Why it fails", "why-it-fails-2"],
      ["figure", "Failures per week", "failures-per-week"],
      ["chart", "Failures by cause", "failures-by-cause"],
      ["section", "Next steps", "next-steps"],
      ["callout", "Heads up", "heads-up"],
      ["card", "Owner", "owner"],
      ["card", "Owner", "owner-2"],
      ["chart", "Load", "load"],
    ]);
  });

  it("falls back to the kind and its number without a title, and a table's caption wins", () => {
    const s = findSections(
      "<table><caption>Costs</caption><tr><td>1</td></tr></table><svg></svg><div class='card'><p>x</p></div>",
    );
    expect(s.map((x) => [x.title, x.anchor])).toEqual([
      ["Costs", "costs"],
      ["Chart 1", "chart-1"],
      ["Card 1", "card-1"],
    ]);
  });

  it("ignores tags in comments, scripts, styles and attribute values", () => {
    const s = findSections(
      `<!-- <h2>No</h2> --><script>"<table>"</script><style>.a{}</style><p title="<h2>no</h2>">x</p><h2>Yes</h2>`,
    );
    expect(s.map((x) => x.title)).toEqual(["Yes"]);
  });

  it("reads a stray / between attributes as the browser does, and > inside quotes as text", () => {
    const html = `<div / x='a>' class="card"><h3>Owner</h3></div><div / title="x> <h2>T</h2> y">z</div>`;
    expect(findSections(html).map((x) => x.title)).toEqual(["Owner"]);
    expect(stampSections(html)).toBe(
      `<div data-dh-section="owner" / x='a>' class="card"><h3>Owner</h3></div><div / title="x> <h2>T</h2> y">z</div>`,
    );
  });

  it("counts nothing inside a chart, and titles a bars chart by the heading above it", () => {
    const s = findSections(
      `<h2>By cause</h2><div class="bars"><div class="danger"><span>Declined</span><b>412</b></div><div class="warn"><b>139</b></div></div>`,
    );
    expect(s.map((x) => [x.kind, x.title])).toEqual([
      ["section", "By cause"],
      ["chart", "By cause"],
    ]);
  });

  it("keeps only plain ids as anchors", () => {
    const s = findSections(`<h2 id='a"b'>One</h2><h2 id="ok_1">Two</h2>`);
    expect(s.map((x) => x.anchor)).toEqual(["one", "ok_1"]);
  });
});

describe("readSection", () => {
  it("gives a table's rows as cells", () => {
    expect(readSection(PAGE, "why-it-fails-2")!.text).toBe("Cause | Count\nTimeout | 42");
  });

  it("gives a chart's title and labels", () => {
    expect(readSection(PAGE, "failures-by-cause")!.text).toBe(
      "Failures by cause\nTimeout\n42\ninner",
    );
  });

  it("gives an h2 section's text up to the next h2", () => {
    const text = readSection(PAGE, "why-it-fails")!.text;
    expect(text.startsWith("Why it fails\nTimeouts, mostly.\nCause | Count")).toBe(true);
    expect(text).not.toContain("Next steps");
  });

  it("is null for an anchor the page doesn't have", () => {
    expect(readSection(PAGE, "gone")).toBeNull();
  });
});

describe("stampSections", () => {
  it("adds the anchor attribute after each section's tag name and changes nothing else", () => {
    const html = `<h2 class="x">A</h2><p>t</p><table><tr><td>1</td></tr></table>`;
    const stamped = stampSections(html);
    expect(stamped).toBe(
      `<h2 data-dh-section="a" class="x">A</h2><p>t</p><table data-dh-section="a-2"><tr><td>1</td></tr></table>`,
    );
    expect(stamped.replace(/ data-dh-section="[^"]*"/g, "")).toBe(html);
  });

  it("takes a per-page attribute name, and only one of dev-hub's", () => {
    expect(stampSections("<table></table>", "data-dh-section-00ff00ff")).toBe(
      '<table data-dh-section-00ff00ff="table-1"></table>',
    );
    expect(() => stampSections("<h2>a</h2>", "onclick")).toThrow("not a section attribute");
  });
});

describe("a section's characters and a range's text (T-119)", () => {
  it("spans an element to its end tag's end, and an h2 to the next h2, a style included", () => {
    const html = `<h2>A</h2><table><tr><td>1</td></tr></table><style>.a{}</style><!-- c --><h2>B</h2><p>b</p>`;
    expect(findSections(html).map((s) => html.slice(s.start, s.end))).toEqual([
      "<h2>A</h2><table><tr><td>1</td></tr></table><style>.a{}</style><!-- c -->",
      "<table><tr><td>1</td></tr></table>",
      "<h2>B</h2><p>b</p>",
    ]);
  });

  it("reads the text of the tokens a range holds, cutting a text at either end", () => {
    expect(rangeText("<p>Hello</p><p>World</p>", 5, 20)).toBe("llo\nWorld");
    expect(rangeText('<p class="x">Hi</p>', 3, 19)).toBe("Hi");
  });
});
