import { describe, expect, it } from "vite-plus/test";
import { SHORT_MAX, shortText, summaryLine } from "./summary.ts";

describe("summaryLine", () => {
  it("takes the first heading, wherever it is", () => {
    expect(summaryLine("Some intro.\n\n## Plan: **three** steps\n\n- one")).toBe(
      "Plan: three steps",
    );
  });

  it("skips headings inside code blocks", () => {
    expect(summaryLine("```\n# not a heading\n```\nThe real start. More.")).toBe("The real start.");
  });

  it("takes the first sentence of the first prose line, past tables", () => {
    expect(summaryLine("| a | b |\n|---|---|\n| 1 | 2 |\nVerdict: ready. Ship it.")).toBe(
      "Verdict: ready.",
    );
    expect(summaryLine("- [Edge cases](devhub:page/x) found")).toBe("Edge cases found");
  });

  it("clips a long line at a word", () => {
    const line = summaryLine(`${"word ".repeat(60)}end`);
    expect(line.length).toBeLessThanOrEqual(160);
    expect(line.endsWith("…")).toBe(true);
  });
});

describe("shortText", () => {
  it("keeps a short text whole", () => {
    expect(shortText("Short.")).toEqual({ text: "Short.", truncated: false });
  });

  it("doesn't repeat a first line that has marks or links", () => {
    const short = shortText(`## Plan: **three** steps\n\n${"x ".repeat(400)}`);
    expect(short.text.startsWith("## Plan: **three** steps\n\nx")).toBe(true);
    const linked = shortText(`- [Edge cases](devhub:page/x) found here.\n${"y ".repeat(400)}`);
    expect(linked.text.startsWith("- [Edge cases]")).toBe(true);
  });

  it("cuts a long text to its start, led by a summary line that comes later", () => {
    const long = `${"Preamble line here.\n".repeat(20)}## The plan\n${"x ".repeat(400)}`;
    const short = shortText(long);
    expect(short.truncated).toBe(true);
    expect(short.text.length).toBeLessThanOrEqual(SHORT_MAX);
    expect(short.text.startsWith("The plan\n\nPreamble")).toBe(true);
  });
});
