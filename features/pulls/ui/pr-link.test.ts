// The `pr` mention's link form (code-references.md 1): what a target and its params read as.

import { describe, expect, it } from "vite-plus/test";
import {
  findPrs,
  linesParams,
  parsePrTarget,
  plainPrRepo,
  prLabel,
  prLinkOf,
  rangeOfLines,
} from "./pr-link.ts";

const SHA = "abc1234";

describe("parsePrTarget", () => {
  it("reads a bare number as the PR's page", () => {
    expect(parsePrTarget("123", {})).toEqual({ number: 123, side: "head" });
  });

  it("reads a file, its lines, commit and side", () => {
    expect(
      parsePrTarget("123/src/a.ts:L10-L24", { commit: SHA, side: "base", project: "api" }),
    ).toEqual({
      number: 123,
      path: "src/a.ts",
      range: { from: 10, to: 24 },
      commit: SHA,
      side: "base",
    });
    expect(parsePrTarget("7/a.ts", {})).toEqual({ number: 7, path: "a.ts", side: "head" });
    expect(parsePrTarget("7/a.ts:42", {})?.range).toEqual({ from: 42, to: 42 });
  });

  it("refuses what the verb would refuse", () => {
    for (const bad of [
      "0",
      "-1",
      "01",
      "abc",
      "2147483648",
      "123/",
      "123//a.ts",
      "123/../a.ts",
      "123/./a.ts",
      "123/a.ts\0",
      "123/a\nb.ts",
    ]) {
      expect(parsePrTarget(bad, {}), bad).toBeNull();
    }
    expect(parsePrTarget("1/a.ts", { commit: "xyz1234" })).toBeNull();
    expect(parsePrTarget("1/a.ts", { commit: "abc12" })).toBeNull();
    expect(parsePrTarget("1/a.ts", { side: "left" })).toBeNull();
    expect(parsePrTarget("1/a.ts", { commit: "A".repeat(41).toLowerCase() })).toBeNull();
  });

  it("takes an upper-case commit as lower case", () => {
    expect(parsePrTarget("1/a.ts", { commit: "ABC1234" })?.commit).toBe("abc1234");
  });
});

describe("the label and the link", () => {
  it("labels #123 and the file's name with the range", () => {
    expect(prLabel({ number: 123, side: "head" })).toBe("#123");
    expect(
      prLabel({ number: 123, path: "src/a.ts", range: { from: 10, to: 24 }, side: "head" }),
    ).toBe("#123 a.ts:10–24");
    expect(prLabel({ number: 1, path: "a/b.ts", range: { from: 5, to: 5 }, side: "base" })).toBe(
      "#1 b.ts:5 (old)",
    );
    expect(prLabel({ number: 1, path: "a/b.ts", side: "head" })).toBe("#1 b.ts");
  });

  it("writes a link a parse reads back", () => {
    const ref = {
      number: 9,
      path: "src/a b.ts",
      range: { from: 3, to: 8 },
      commit: "a".repeat(40),
      side: "base" as const,
    };
    const link = prLinkOf(ref, "api");
    expect(link).toMatch(/^devhub:pr\/9\/src\/a%20b\.ts:L3-L8\?/);
    expect(link).toContain("side=base");
    expect(link).toContain("project=api");
  });

  it("leaves out the head side and an absent commit", () => {
    expect(prLinkOf({ number: 9, path: "a.ts", side: "head" }, "p")).toBe(
      "devhub:pr/9/a.ts?project=p",
    );
  });
});

describe("the lines view's params", () => {
  it("round-trips a range and leaves the rest out when absent", () => {
    const params = linesParams("p1", {
      number: 4,
      path: "a.ts",
      range: { from: 2, to: 9 },
      commit: SHA,
      side: "base",
    });
    expect(params).toEqual({
      project: "p1",
      number: "4",
      path: "a.ts",
      side: "base",
      commit: SHA,
      from: "2",
      to: "9",
    });
    expect(rangeOfLines(params)).toEqual({ from: 2, to: 9 });
    expect(linesParams("p1", { number: 4, path: "a.ts", side: "head" })).toEqual({
      project: "p1",
      number: "4",
      path: "a.ts",
      side: "head",
    });
    expect(rangeOfLines({})).toBeUndefined();
  });
});

describe("a PR number in plain text", () => {
  const found = (text: string) =>
    findPrs(text, {}).map((m) => [text.slice(m.index, m.index + m.length), m.target]);

  it("finds PR #12, PR 12, PR#12, pull request #12 and a bare #12, with the words", () => {
    expect(
      found("See PR #12, pr 13 and PR#14; pull request 15, Pull requests #16, then #1234."),
    ).toEqual([
      ["PR #12", "12"],
      ["pr 13", "13"],
      ["PR#14", "14"],
      ["pull request 15", "15"],
      ["Pull requests #16", "16"],
      ["#1234", "1234"],
    ]);
  });

  it("names the chat's project in the link it makes", () => {
    expect(findPrs("PR #12", { project: "p1" })).toEqual([
      { index: 0, length: 6, target: "12", params: { project: "p1" } },
    ]);
  });

  it("leaves a one-digit #N, another repo's, an anchor, an entity, a colour or a version", () => {
    expect(
      found(
        "#1 first, acme/shop#12, page#12, /#12, &#123;, #12abc, #12-a, #12.5, PR-12, PR #0, PR #2147483648, 3 PRs 12 hours ago, acme/api PR #12, PR 12:30",
      ),
    ).toEqual([]);
  });
});

describe("which repo a plain PR number links to", () => {
  const known = [
    { repo: "acme/shop", number: 12 },
    { repo: "acme/shop", number: 40 },
    { repo: "acme/api", number: 40 },
    { repo: "acme/api", number: 7 },
  ];

  it("in a project: PR #N in its repo; a bare #N only when pulls knows it there", () => {
    expect(plainPrRepo(known, 99, false, "acme/shop")).toBe("acme/shop");
    expect(plainPrRepo(known, 12, true, "acme/shop")).toBe("acme/shop");
    expect(plainPrRepo(known, 99, true, "acme/shop")).toBeNull();
    expect(plainPrRepo(known, 7, true, "acme/shop")).toBeNull();
    expect(plainPrRepo(known, 12, false, null)).toBeNull();
  });

  it("with no project: the one repo pulls knows the number in, else none", () => {
    expect(plainPrRepo(known, 12, true, undefined)).toBe("acme/shop");
    expect(plainPrRepo(known, 40, false, undefined)).toBeNull();
    expect(plainPrRepo(known, 99, false, undefined)).toBeNull();
  });
});
