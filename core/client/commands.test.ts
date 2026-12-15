import { describe, expect, it, vi } from "vite-plus/test";
import {
  collectCommands,
  creators,
  groupBy,
  isAvailable,
  matchScore,
  searchEntries,
} from "./commands.ts";
import { collectFeatureUis } from "./discovery.ts";
import { defineFeatureUi, type CommandContext, type FeatureCommand } from "./feature-ui.ts";

const command = (id: string, extra: Partial<FeatureCommand> = {}): FeatureCommand => ({
  id,
  title: id,
  group: "G",
  run: () => {},
  ...extra,
});

describe("creators", () => {
  it("lists the commands that create something, by their place in the New menu", () => {
    const list = [
      command("tickets.new", { create: { label: "Ticket", order: 10 } }),
      command("a.other"),
      command("rooms.new", { create: { label: "Room", order: 20 } }),
      command("sessions.new", { create: { label: "Session" } }),
      command("b.unordered", { create: { label: "Thing" } }),
    ];
    expect(creators(list).map((c) => c.id)).toEqual([
      "sessions.new",
      "b.unordered",
      "tickets.new",
      "rooms.new",
    ]);
    expect(creators([command("a.other")])).toEqual([]);
  });
});

describe("collectCommands", () => {
  it("keeps the order, the shell's first, and drops taken ids and shortcuts", () => {
    const warn = vi.fn();
    const out = collectCommands(
      [
        { source: "shell", commands: [command("shell.palette", { shortcut: "mod+k" })] },
        {
          source: "a",
          commands: [
            command("a.one", { shortcut: "g a" }),
            command("shell.palette"),
            command("a.two", { shortcut: "MOD+K" }),
          ],
        },
      ],
      warn,
    );
    expect(out.map((c) => c.id)).toEqual(["shell.palette", "a.one"]);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("collects the enabled features' commands, palette sources and key hints", () => {
    const path = (n: string) => `../../features/${n}/ui/index.tsx`;
    const ui = collectFeatureUis(
      {
        [path("a")]: defineFeatureUi({
          commands: [command("a.x")],
          keys: [{ group: "A", title: "Move", shortcut: "arrowdown" }],
        }),
        [path("b")]: defineFeatureUi({
          commands: [command("b.x")],
          palette: [{ id: "b", group: "B", useItems: () => [] }],
        }),
        [path("off")]: defineFeatureUi({ commands: [command("off.x")] }),
      },
      ["b", "a"],
    );
    expect(ui.commands.map((c) => c.id)).toEqual(["b.x", "a.x"]);
    expect(ui.palette.map((p) => p.id)).toEqual(["b"]);
    expect(ui.keys.map((k) => k.title)).toEqual(["Move"]);
  });
});

it("isAvailable asks the command's `when`", () => {
  const ctx: CommandContext = {
    pane: "center",
    view: null,
    views: { center: null, right: null },
  };
  expect(isAvailable(command("a"), ctx)).toBe(true);
  expect(isAvailable(command("b", { when: (c) => c.view !== null }), ctx)).toBe(false);
});

it("groupBy keeps first-seen group order", () => {
  expect(groupBy(["a1", "b1", "a2"], (s) => s[0]!)).toEqual([
    ["a", ["a1", "a2"]],
    ["b", ["b1"]],
  ]);
});

describe("palette search", () => {
  it("ranks a prefix over a word start over a substring over letters in order", () => {
    expect(matchScore("new", "New session")).toBeGreaterThan(matchScore("ses", "New session"));
    expect(matchScore("ses", "New session")).toBeGreaterThan(matchScore("ssi", "New session"));
    expect(matchScore("nss", "New session")).toBeGreaterThan(0);
    expect(matchScore("xyz", "New session")).toBe(0);
  });

  const entries = [
    { title: "Focus sidebar", keywords: ["go", "navigation"] },
    { title: "New session", keywords: ["start", "create"] },
    { title: "Rename session", detail: "Sessions" },
    { title: "Fix login bug", detail: "dev-hub" },
  ];

  it("keeps everything for an empty query, up to the limit", () => {
    expect(searchEntries("", entries)).toEqual(entries);
    expect(searchEntries("  ", entries, 2)).toHaveLength(2);
  });

  it("matches titles, details and keywords, best first", () => {
    expect(searchEntries("session", entries).map((e) => e.title)).toEqual([
      "New session",
      "Rename session",
    ]);
    expect(searchEntries("create", entries).map((e) => e.title)).toEqual(["New session"]);
    expect(searchEntries("dev-hub", entries).map((e) => e.title)).toEqual(["Fix login bug"]);
  });

  it("needs every word to match, fuzzily", () => {
    expect(searchEntries("ren sess", entries).map((e) => e.title)).toEqual(["Rename session"]);
    expect(searchEntries("fcs sdbr", entries).map((e) => e.title)).toEqual(["Focus sidebar"]);
    expect(searchEntries("new zebra", entries)).toEqual([]);
  });
});
