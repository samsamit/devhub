import { describe, expect, it } from "vite-plus/test";
import {
  composeFile,
  formatValue,
  inProject,
  libraryItemName,
  sameNameElsewhere,
  parseValue,
  shortPath,
  showValue,
  takesOver,
  valueText,
} from "./format.ts";
import type { HarnessFile } from "./types.ts";

it("shows strings as they are and anything else as compact JSON", () => {
  expect(formatValue("opus")).toBe("opus");
  expect(formatValue(true)).toBe("true");
  expect(formatValue({ type: "command", command: "x" })).toBe('{"type":"command","command":"x"}');
  expect(formatValue(undefined)).toBe("undefined");
});

it("writes a new skill or agent as frontmatter plus instructions, and a rule as its text", () => {
  expect(
    composeFile("skill", { name: "deploy", description: "Use: to ship", body: "# Deploy" }),
  ).toBe('---\nname: deploy\ndescription: "Use: to ship"\n---\n\n# Deploy\n');
  expect(composeFile("rule", { name: "", description: "", body: "Be brief.\n\n" })).toBe(
    "Be brief.\n",
  );
});

it("reads a typed settings value as JSON when it parses, else as text, and back", () => {
  expect(parseValue('["Read"]')).toEqual(["Read"]);
  expect(parseValue("true")).toBe(true);
  expect(parseValue("opus")).toBe("opus");
  expect(valueText("opus")).toBe("opus");
  expect(valueText("true")).toBe('"true"');
  expect(parseValue(valueText("true"))).toBe("true");
  expect(valueText(["Read"])).toBe('[\n  "Read"\n]');
});

it("names a library item by its folder or file, as library.copy takes it", () => {
  const lib = "/h/library";
  expect(libraryItemName("/h/library/skills/review/SKILL.md", lib)).toBe("review");
  expect(libraryItemName("/h/library/agents/scout.md", lib)).toBe("scout");
  expect(libraryItemName("/h/library/agents/team/scout.md", lib)).toBeNull();
  expect(libraryItemName("/other/skills/review/SKILL.md", lib)).toBeNull();
});

it("writes paths in a project's folder from the project's name, leaving others whole", () => {
  const api = { name: "api", path: "/home/me/work/api" };
  expect(
    inProject("/home/me/work/api/.claude/skills/x already exists; edit that file instead", api),
  ).toBe("api/.claude/skills/x already exists; edit that file instead");
  expect(inProject("/home/me/work/api-v2/x is taken", api)).toBe("/home/me/work/api-v2/x is taken");
  expect(inProject("/srv/x is taken", { name: "api", path: "/home/me/work/api/" })).toBe(
    "/srv/x is taken",
  );
  expect(inProject("/mnt/home/me/work/api/x is taken", api)).toBe(
    "/mnt/home/me/work/api/x is taken",
  );
  expect(inProject("/x is taken", { name: "root", path: "/" })).toBe("/x is taken");
});

describe("shortPath", () => {
  const project = { name: "api", path: "/Users/me/work/api" };
  it("writes a project's files from its name, home from ~, and leaves the rest", () => {
    expect(shortPath("/Users/me/work/api/.claude/settings.json", project)).toBe(
      "api/.claude/settings.json",
    );
    expect(shortPath("/Users/me/.claude/skills/x/SKILL.md", project)).toBe(
      "~/.claude/skills/x/SKILL.md",
    );
    expect(shortPath("/home/me/.claude/settings.json")).toBe("~/.claude/settings.json");
    expect(shortPath("/Users/Shared/claude/managed-settings.json")).toBe(
      "/Users/Shared/claude/managed-settings.json",
    );
    expect(shortPath("/Library/Application Support/ClaudeCode/managed-settings.json")).toBe(
      "/Library/Application Support/ClaudeCode/managed-settings.json",
    );
  });
});

describe("showValue", () => {
  it("names a permission mode, with the value Claude Code reads beside it", () => {
    expect(showValue("permissions.defaultMode", "acceptEdits")).toEqual({
      kind: "text",
      text: "Accept edits",
      note: "acceptEdits",
    });
    expect(showValue("permissions.defaultMode", "somethingNew")).toEqual({
      kind: "text",
      text: "somethingNew",
    });
  });

  it("writes booleans as On and Off, and env values as set or empty", () => {
    expect(showValue("alwaysThinkingEnabled", true)).toEqual({ kind: "text", text: "On" });
    expect(showValue("includeCoAuthoredBy", false)).toEqual({ kind: "text", text: "Off" });
    expect(showValue("cleanupPeriodDays", 30)).toEqual({ kind: "text", text: "30" });
    expect(showValue("env.TOKEN", "(set)")).toEqual({ kind: "text", text: "Set (value hidden)" });
    expect(showValue("env.TOKEN", "(empty)")).toEqual({ kind: "text", text: "Empty" });
  });

  it("reads a permission rule as its tool and what it covers", () => {
    expect(showValue("permissions.allow", "Bash(pnpm test *)")).toEqual({
      kind: "rule",
      tool: "Bash",
      target: "pnpm test *",
    });
    expect(showValue("permissions.deny", "WebFetch")).toEqual({
      kind: "rule",
      tool: "WebFetch",
      target: null,
    });
    expect(showValue("permissions.allow", "mcp__github__search")).toEqual({
      kind: "rule",
      tool: "mcp__github__search",
      target: null,
    });
  });

  it("reads a hook as its matcher and commands", () => {
    expect(
      showValue("hooks.PostToolUse", {
        matcher: "Edit|Write",
        hooks: [
          { type: "command", command: "pnpm fmt" },
          { type: "prompt", prompt: "Check" },
        ],
      }),
    ).toEqual({
      kind: "hook",
      matcher: "Edit|Write",
      commands: ["pnpm fmt", "Check (prompt hook)"],
    });
    expect(
      showValue("hooks.Stop", {
        hooks: [{ type: "command", command: "x", timeout: 30, async: true }],
      }),
    ).toEqual({ kind: "hook", matcher: null, commands: ["x (timeout 30s, async)"] });
    expect(showValue("hooks.Stop", { hooks: [{ type: "command", command: "x" }] })).toEqual({
      kind: "hook",
      matcher: null,
      commands: ["x"],
    });
  });

  it("shows other lists as items and objects as fields, paths in monospace", () => {
    expect(showValue("sandbox.excluded", ["a", 1])).toEqual({
      kind: "list",
      items: [
        { kind: "text", text: "a" },
        { kind: "text", text: "1" },
      ],
    });
    expect(showValue("statusLine", { type: "command", padding: 0 })).toEqual({
      kind: "fields",
      fields: [
        ["type", { kind: "text", text: "command" }],
        ["padding", { kind: "text", text: "0" }],
      ],
    });
    expect(showValue("permissions.additionalDirectories", "../shared")).toEqual({
      kind: "text",
      text: "../shared",
      mono: true,
    });
    expect(showValue("x", null)).toEqual({ kind: "text", text: "Not set" });
    expect(showValue("attribution.commit", "")).toEqual({ kind: "text", text: "Empty" });
  });
});

describe("takesOver", () => {
  const model = {
    key: "model",
    kind: "value" as const,
    value: "claude-opus-5-5",
    from: { scope: "local" as const, path: "/p/.claude/settings.local.json" },
    overrides: [
      { scope: "project" as const, path: "/p/.claude/settings.json", value: "claude-sonnet-5-5" },
      { scope: "user" as const, path: "/h/settings.json", value: "claude-haiku-5-5" },
    ],
    entries: [],
    description: null,
  };
  it("names the next file's value when the winning one goes", () => {
    expect(takesOver(model, "local")).toBe("claude-sonnet-5-5 from the project file takes over.");
  });
  it("keeps an env value hidden", () => {
    expect(takesOver({ ...model, key: "env.TOKEN" }, "local")).toBe(
      "The project file's value takes over.",
    );
  });
  it("says the winning value stays when a lower file's goes", () => {
    expect(takesOver(model, "project")).toBe("The local file's value stays in force.");
  });
  it("names values as the list shows them, and the default when nothing is left", () => {
    const mode = {
      ...model,
      key: "permissions.defaultMode",
      overrides: [{ scope: "user" as const, path: "/h/settings.json", value: "acceptEdits" }],
    };
    expect(takesOver(mode, "local")).toBe("Accept edits from the personal file takes over.");
    expect(takesOver({ ...model, overrides: [] }, "local")).toBe(
      "Claude Code's default takes over.",
    );
  });
});

it("finds the same skill or agent name under another prefix, but not plain overrides", () => {
  const f = (scope: HarnessFile["scope"], name: string, kind: HarnessFile["kind"] = "agent") => ({
    kind,
    name,
    scope,
    description: null,
    path: `/${scope}/${name}`,
    problems: [],
    shadowedBy: null,
  });
  const project = f("project", "review");
  const user = f("user", "review");
  const library = f("library", "dev-hub:review");
  const personal = f("personal", "personal:review");
  const skill = f("personal", "personal:review", "skill");
  const all = [project, user, library, personal, skill, f("library", "dev-hub:other")];
  expect(sameNameElsewhere(personal, all)).toEqual([project, user, library]);
  // ~/.claude and the project override each other; shadowedBy says so.
  expect(sameNameElsewhere(project, all)).toEqual([library, personal]);
  expect(sameNameElsewhere(f("project", "CLAUDE.md", "rule"), all)).toEqual([]);
});
