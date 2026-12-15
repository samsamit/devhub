import { expect, it } from "vite-plus/test";
import {
  hintOf,
  inReadingOrder,
  nameOf,
  PRECEDENCE,
  sectionOf,
  summarize,
} from "./settings-words.ts";
import type { Setting } from "./types.ts";

const value = (key: string, v: unknown, scope = "project", description: string | null = null) =>
  ({
    key,
    kind: "value",
    value: v,
    from: { scope, path: `/p/${scope}.json` },
    overrides: [],
    entries: [],
    description,
  }) as Setting;

/** A list setting; `ignored` marks items Claude Code ignores (a managed policy's own-rules-only flag). */
const list = (key: string, items: unknown[], ignored: unknown[] = []) =>
  ({
    key,
    kind: "list",
    value: items.filter((i) => !ignored.includes(i)),
    from: null,
    overrides: [],
    entries: items.map((v) => ({
      scope: "project",
      path: "/p/project.json",
      value: v,
      ignored: ignored.includes(v) ? "managed only" : null,
    })),
    description: null,
  }) as Setting;

it("puts settings in sections by what people ask, MCP servers and plugins apart", () => {
  expect(sectionOf("permissions.allow")).toBe("permissions");
  expect(sectionOf("hooks.PostToolUse")).toBe("hooks");
  expect(sectionOf("env.FOO")).toBe("env");
  expect(sectionOf("enabledPlugins.commit@market")).toBe("mcp");
  expect(sectionOf("enabledMcpjsonServers")).toBe("mcp");
  expect(sectionOf("model")).toBe("general");
  expect(sectionOf("cleanupPeriodDays")).toBe("general");
});

it("leads with the permission mode and the model, the rest by key", () => {
  const keys = inReadingOrder(
    [
      "permissions.deny",
      "cleanupPeriodDays",
      "model",
      "permissions.allow",
      "alwaysThinkingEnabled",
      "permissions.defaultMode",
    ].map((k) => value(k, 1)),
  ).map((s) => s.key);
  expect(keys).toEqual([
    "permissions.defaultMode",
    "permissions.allow",
    "permissions.deny",
    "model",
    "alwaysThinkingEnabled",
    "cleanupPeriodDays",
  ]);
});

it("names common keys plainly and keeps Claude Code's key beside them", () => {
  expect(nameOf("permissions.defaultMode")).toEqual({
    name: "Default permission mode",
    mono: false,
    code: "permissions.defaultMode",
  });
  expect(nameOf("env.STRIPE_KEY")).toEqual({ name: "STRIPE_KEY", mono: true, code: null });
  expect(nameOf("hooks.PostToolUse")).toEqual({
    name: "After a tool runs",
    mono: false,
    code: "PostToolUse",
  });
  expect(nameOf("hooks.WorktreeCreate")).toEqual({
    name: "WorktreeCreate",
    mono: true,
    code: null,
  });
  expect(nameOf("enabledPlugins.commit@market")).toEqual({
    name: "commit@market",
    mono: true,
    code: "enabledPlugins",
  });
  expect(nameOf("someNewKey")).toEqual({ name: "someNewKey", mono: true, code: null });
});

it("says the permission mode setting is where a terminal starts, and flags deprecated keys", () => {
  // dev-hub passes each session's own mode, so defaultMode only applies to `claude` in a terminal.
  expect(hintOf(value("permissions.defaultMode", "acceptEdits")).text).toBe(
    "Where claude in a terminal starts; a dev-hub session takes the mode picked in its composer. In this mode it edits files without asking and asks before other commands.",
  );
  expect(hintOf(value("permissions.allow", [])).text).toBe("Tool uses that run without asking.");
  expect(
    hintOf(
      value("includeCoAuthoredBy", false, "project", "DEPRECATED. Use 'attribution' instead."),
    ),
  ).toEqual({ text: "Use 'attribution' instead.", deprecated: true });
  expect(hintOf(value("env.FOO", "(set)", "project", "An environment variable.")).text).toBeNull();
  expect(hintOf(value("cleanupPeriodDays", 30, "user", "Days to keep.")).text).toBe(
    "Days to keep.",
  );
});

it("sums up the model, the rules every session follows, and the terminal's mode", () => {
  const s = summarize([
    value("model", "claude-opus-5-5", "local"),
    value("permissions.defaultMode", "acceptEdits"),
    list("permissions.allow", ["Bash(ls)", "Read", "Edit"], ["Edit"]),
    list("permissions.deny", ["Read(./.env)"]),
  ]);
  expect(s.model).toEqual({ text: "claude-opus-5-5", from: "local" });
  // Ignored items don't count, as the list row's count doesn't.
  expect(s.rules).toBe(
    "Permission rules for every session: 2 allow (run without asking), 1 deny (refused).",
  );
  expect(s.terminalMode).toEqual({ name: "Accept edits", from: "project" });
});

it("sums up Claude Code's defaults when nothing is set", () => {
  const s = summarize([]);
  expect(s.model).toEqual({ text: "Claude Code's default model", from: null });
  expect(s.rules).toBe("No permission rules: each tool use follows the session's permission mode.");
  expect(s.terminalMode).toEqual({ name: "Ask before edits", from: null });
});

it("names the files' order highest first", () => {
  expect(PRECEDENCE).toBe(
    "Where two files set the same value, the higher one wins: Managed, then Local, then Project, then Personal.",
  );
});
