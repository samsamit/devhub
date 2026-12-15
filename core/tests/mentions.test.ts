// The mention link form and plain-text recognition (docs/specs/mentions.md 1, 2).

import { describe, expect, it } from "vite-plus/test";
import {
  findMentions,
  formatLineRange,
  formatMention,
  matchAll,
  parseMention,
  splitLineRange,
} from "../mentions.ts";

describe("the devhub: link form", () => {
  it("reads kind, target and params", () => {
    expect(parseMention("devhub:ticket/T-12")).toEqual({
      kind: "ticket",
      target: "T-12",
      params: {},
    });
    expect(parseMention("devhub:path//tmp/t12-shots")?.target).toBe("/tmp/t12-shots");
    expect(parseMention("devhub:file/src/a.ts:42?project=billing-api")).toEqual({
      kind: "file",
      target: "src/a.ts:42",
      params: { project: "billing-api" },
    });
    expect(parseMention("DevHub:Settings/Projects/Ticket%20card")).toEqual({
      kind: "settings",
      target: "Projects/Ticket card",
      params: {},
    });
  });

  it("refuses other URLs and malformed links", () => {
    for (const href of [
      "https://x.y/devhub:ticket/T-1",
      "devhub:",
      "devhub:ticket",
      "devhub:/T-1",
      "devhub:ticket/",
      "devhub:Tick et/T-1",
      "devhub:ticket/%E0%A4%A",
    ]) {
      expect(parseMention(href), href).toBeNull();
    }
  });

  it("round-trips through formatMention", () => {
    for (const [kind, target, params] of [
      ["path", "/Users/me/My Shots/a#1.png", {}],
      ["file", "src/a b.ts:3", { project: "web app" }],
      ["ticket", "ENG-43", {}],
    ] as const) {
      const href = formatMention(kind, target, params);
      expect(parseMention(href)).toEqual({ kind, target, params });
    }
    expect(formatMention("path", "/tmp/x:1")).toBe("devhub:path//tmp/x:1");
  });
});

describe("findMentions", () => {
  const keys = {
    kind: "ticket",
    find: (text: string) => matchAll(text, /\b[A-Z]+-\d+\b/, (m) => ({ target: m[0] })),
  };
  const paths = {
    kind: "path",
    find: (text: string) => matchAll(text, /\/[\w/-]+/, (m) => ({ target: m[0] })),
  };

  it("finds each kind's matches in order", () => {
    expect(findMentions("T-1 then /tmp/x and T-2", [keys, paths])).toEqual([
      { kind: "ticket", index: 0, length: 3, target: "T-1" },
      { kind: "path", index: 9, length: 6, target: "/tmp/x" },
      { kind: "ticket", index: 20, length: 3, target: "T-2" },
    ]);
  });

  it("keeps the earliest, then the longest, of overlapping matches", () => {
    // "/tmp/T-1" holds a key; the path starts first and wins.
    expect(findMentions("/tmp/T-1", [keys, paths]).map((m) => m.kind)).toEqual(["path"]);
    const short = { kind: "a", find: () => [{ index: 0, length: 2, target: "ab" }] };
    const long = { kind: "b", find: () => [{ index: 0, length: 4, target: "abcd" }] };
    expect(findMentions("abcd", [short, long]).map((m) => m.kind)).toEqual(["b"]);
  });

  it("drops matches outside the text", () => {
    const bad = { kind: "x", find: () => [{ index: 2, length: 9, target: "x" }] };
    expect(findMentions("abc", [bad])).toEqual([]);
  });

  it("gives each finder the chat's scope", () => {
    const seen: unknown[] = [];
    findMentions("x", [{ kind: "f", find: (_t, scope) => (seen.push(scope), []) }], {
      project: "p1",
    });
    expect(seen).toEqual([{ project: "p1" }]);
  });
});

describe("line ranges at the end of a target", () => {
  it("reads every form", () => {
    const r = (from: number, to = from) => ({ from, to });
    expect(splitLineRange("a.ts:42")).toEqual({ base: "a.ts", range: r(42) });
    expect(splitLineRange("a.ts:42:7")).toEqual({ base: "a.ts", range: r(42) });
    expect(splitLineRange("a.ts:L10")).toEqual({ base: "a.ts", range: r(10) });
    expect(splitLineRange("a.ts:L10-L24")).toEqual({ base: "a.ts", range: r(10, 24) });
    expect(splitLineRange("a.ts:10-24")).toEqual({ base: "a.ts", range: r(10, 24) });
    expect(splitLineRange("a.ts:L10-24")).toEqual({ base: "a.ts", range: r(10, 24) });
    expect(splitLineRange("a.ts#L10-L24")).toEqual({ base: "a.ts", range: r(10, 24) });
    expect(splitLineRange("a.ts#L10")).toEqual({ base: "a.ts", range: r(10) });
    expect(splitLineRange("a.ts")).toEqual({ base: "a.ts" });
  });

  it("reads an en dash, and stays plain when the suffix is ambiguous", () => {
    expect(splitLineRange("a.ts:10–24").range).toEqual({ from: 10, to: 24 });
    expect(splitLineRange("a.ts#L10–L24").range).toEqual({ from: 10, to: 24 });
    for (const bad of ["a.ts:1:2:3", "a.ts:1-2-3", "a.ts:12:30-13", "a.ts:10-24x"]) {
      expect(splitLineRange(bad)).toEqual({ base: bad });
    }
  });

  it("keeps a # that is part of a file name", () => {
    expect(splitLineRange("docs/c#sharp.md")).toEqual({ base: "docs/c#sharp.md" });
    expect(splitLineRange("a#L1x.ts")).toEqual({ base: "a#L1x.ts" });
    expect(splitLineRange("docs/c#L2.md")).toEqual({ base: "docs/c#L2.md" });
  });

  it("swaps a reversed range and refuses bad numbers", () => {
    expect(splitLineRange("a.ts:L24-L10").range).toEqual({ from: 10, to: 24 });
    expect(splitLineRange("a.ts:0")).toEqual({ base: "a.ts" });
    expect(splitLineRange("a.ts:L10-L0")).toEqual({ base: "a.ts" });
    expect(splitLineRange("a.ts:L1-L1000001")).toEqual({ base: "a.ts" });
    expect(splitLineRange("a.ts:1000000").range).toEqual({ from: 1000000, to: 1000000 });
  });

  it("writes the canonical form and round-trips", () => {
    expect(formatLineRange("a.ts", { from: 10, to: 24 })).toBe("a.ts:L10-L24");
    expect(formatLineRange("a.ts", { from: 10, to: 10 })).toBe("a.ts:L10");
    expect(formatLineRange("a.ts")).toBe("a.ts");
    for (const range of [
      { from: 3, to: 3 },
      { from: 3, to: 90 },
    ]) {
      expect(splitLineRange(formatLineRange("src/a.ts", range))).toEqual({
        base: "src/a.ts",
        range,
      });
    }
  });
});
