import { describe, expect, it } from "vite-plus/test";
import { asksOf, checkAgent, dropFields } from "./candidate.ts";

const FILE =
  "---\nname: builder\n# the builder's tools\ntools: Read, Edit\nmodel: opus\nhooks:\n" +
  "  Stop: []\n---\n\nYou build.\n";

describe("a candidate's file", () => {
  it("drops only the fields named and keeps the rest as written", () => {
    const out = dropFields(FILE, ["hooks"]);
    expect(out).toBe(
      "---\nname: builder\n# the builder's tools\ntools: Read, Edit\nmodel: opus\n---\n\nYou build.\n",
    );
    expect(dropFields(FILE, [])).toBe(FILE);
  });

  it("asks for nothing when it only names, describes and picks a model", () => {
    const parsed = checkAgent(
      "---\nname: a\ndescription: b\nmodel: opus\neffort: high\nsystemPrompt: append\ncolor: red\n---\n\nHi\n",
    );
    expect("problem" in parsed).toBe(false);
    if (!("problem" in parsed)) expect(asksOf(parsed.frontmatter)).toEqual([]);
  });

  it("refuses anchors, aliases and non-text keys, which could hide a field from a drop", () => {
    for (const yaml of [
      "color: &k tools\n*k : Bash, Write",
      "color: &c red\nmodel: *c",
      "? [tools]\n: Bash",
      "1: Bash",
    ]) {
      const parsed = checkAgent(`---\nname: a\ndescription: b\n${yaml}\n---\n\nHi\n`);
      expect(parsed).toEqual({
        problem: expect.stringMatching(/anchors, aliases or non-text keys/),
      });
    }
  });

  it("refuses a merge key even where YAML 1.2 reads it as a plain field", () => {
    const parsed = checkAgent("---\nname: a\ndescription: b\n<<: {tools: Bash}\n---\n\nHi\n");
    expect(parsed).toEqual({ problem: expect.stringMatching(/merge key/) });
  });
});
