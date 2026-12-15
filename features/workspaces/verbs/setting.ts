import {
  CommandError,
  commandLineText,
  defineVerb,
  fingerprintCommand,
  resolveCommand,
  VerbFailure,
} from "@dev-hub/core";
import { resolve } from "node:path";
import { z } from "zod";
import { DEFAULT_WORKTREE, Kind, Setting, type Command } from "../contract.ts";
import type { ProposalField } from "@dev-hub/core";
import type { StoredSetting } from "../store.ts";
import { emit, fill, git, inside, projectRoot, settingOf, storeOf } from "../workspaces.ts";

const projectId = z.string().min(1).describe("The project (an id from projects.list).");

export const setting = defineVerb({
  name: "workspaces.setting",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "How a ticket of the project gets its own place (its workspace setting): none (sessions run " +
    "in the project folder), worktree (a git worktree per ticket: where, branch, base and an " +
    "optional setup command) or custom (the person's own command). Says why it can't run now " +
    "when a pinned command changed. Only the person changes it (workspaces.setSetting).",
  input: z.object({ projectId }),
  output: z.object({ setting: Setting.describe("The project's setting.") }),
  run: async (input, ctx) => {
    await projectRoot(ctx, input.projectId);
    return { setting: await settingOf(ctx, input.projectId) };
  },
});

const CommandLine = z
  .array(z.string().min(1))
  .min(1)
  .describe(
    "The command first (an absolute path, or a name found on PATH), then each argument as " +
      "its own item; never run through a shell.",
  );

/** A command line as stored: its file resolved to an absolute path, and its pin. */
async function pinned(line: string[], what: string): Promise<{ command: Command; pin: string }> {
  const [first, ...args] = line;
  try {
    const command = { command: await resolveCommand(first!), args };
    return { command, pin: await fingerprintCommand(command.command, command.args) };
  } catch (error) {
    if (error instanceof CommandError) throw new VerbFailure(`the ${what}: ${error.message}`);
    throw error;
  }
}

/** Refuses a command whose file isn't what the person approved (a setting proposal's pin). */
function expectPin(expected: string | undefined, pin: string, what: string) {
  if (expected !== undefined && expected !== pin) {
    throw new VerbFailure(`the ${what}'s file changed since you approved it; nothing was set`);
  }
}

/** What a command's pin leaves out, for the card (setting proposals). */
const UNPINNED =
  "Approving pins the program and the files named by full path. Files it reads besides " +
  "(a package.json script, a relative path) can still change after you approve.";

/** The templates, filled with a sample ticket, must name a folder inside the project and a branch. */
async function checkTemplates(
  root: string,
  worktree: { where: string; branch: string; base: string | null },
): Promise<void> {
  const where = fill(worktree.where, "T-1", "sample");
  if (worktree.where.startsWith("/") || !inside(root, resolve(root, where))) {
    throw new VerbFailure(`where (${worktree.where}) must name a folder inside the project`);
  }
  const branch = fill(worktree.branch, "T-1", "sample").toLowerCase();
  if (branch.startsWith("-") || !(await git(root, ["check-ref-format", "--branch", branch])).ok) {
    throw new VerbFailure(`branch (${worktree.branch}) doesn't make a valid branch name`);
  }
  if (worktree.base?.startsWith("-")) throw new VerbFailure("base isn't a branch name");
}

export const setSetting = defineVerb({
  name: "workspaces.setSetting",
  scope: { project: "projectId" },
  risk: "write",
  // It names commands dev-hub runs as the person: theirs alone (workspaces.md 3.3).
  agents: false,
  description:
    "The person's alone: sets how a ticket of the project gets its own place. worktree takes " +
    "where (relative to the project folder, inside it; {key} and {slug} are filled in), " +
    "branch, base (null: the repo's main branch) and setup (a command line run once inside " +
    "a new worktree, or null); left out, a value keeps what it was. custom takes a command " +
    "line run as `<command> <args…> create|status|remove`; the user's scripts live in " +
    "$DEV_HUB_HOME/scripts by default (scripts.list). Each command is pinned by its " +
    "file's hash: a changed file stops it until it is set again or confirmed (confirm). Emits workspaces.setting.",
  input: z.object({
    projectId,
    kind: Kind.describe("none, worktree or custom."),
    worktree: z
      .object({
        where: z
          .string()
          .min(1)
          .optional()
          .describe("Where a worktree goes; default .claude/worktrees/{key}."),
        branch: z.string().min(1).optional().describe("Its branch name; default {key}-{slug}."),
        base: z
          .string()
          .min(1)
          .nullable()
          .optional()
          .describe("The base branch; null for the main branch."),
        setup: CommandLine.nullable().optional(),
      })
      .optional()
      .describe("The git worktree values."),
    custom: CommandLine.nullable()
      .optional()
      .describe("The custom command line; null to clear it."),
    expectPins: z
      .object({
        custom: z.string().optional().describe("The custom command's file fingerprint."),
        setup: z.string().optional().describe("The setup command's file fingerprint."),
      })
      .optional()
      .meta({ internal: true })
      .describe(
        "dev-hub's own, from an approved setting proposal: the fingerprints the person saw; " +
          "a command whose file reads otherwise now is refused, not pinned.",
      ),
    confirm: z
      .boolean()
      .optional()
      .describe(
        "Confirm the commands kept as they are (not given here) at their files' contents now, " +
          "after one changed since it was set. Without it a changed file stays stopped.",
      ),
  }),
  output: z.object({ setting: Setting.describe("The setting as it reads now.") }),
  // An agent may propose it (settings.propose): the person sees each command verbatim and
  // its file's pin, and their approval sets it, pinned as they saw it (ADR 0016).
  proposable: {
    setting: (input) => `workspaces.setting:${input.projectId}`,
    describe: async (input, ctx) => {
      const root = await projectRoot(ctx, input.projectId);
      if (input.confirm) {
        throw new VerbFailure(
          "confirm can't be proposed: the person confirms a changed command file themselves",
        );
      }
      const was = storeOf(ctx).setting(input.projectId);
      const w = input.worktree;
      // Refused now, as run would refuse it, not only when the person approves.
      await checkTemplates(root, {
        where: w?.where ?? was.worktree.where,
        branch: w?.branch ?? was.worktree.branch,
        base: w?.base !== undefined ? w.base : was.worktree.base,
      });
      const shown = (c: Command | null) => (c ? commandLineText(c.command, c.args) : null);
      const fields: ProposalField[] = [{ label: "Kind", current: was.kind, proposed: input.kind }];
      // A command runs as the person, without asking: each one set widens what agents may do.
      // Its pin covers the program and the files named by full path, and nothing else.
      const command = async (label: string, line: string[] | null, now: Command | null) => {
        const next = line ? await pinned(line, label.toLowerCase()) : null;
        const proposed = next ? shown(next.command) : null;
        fields.push({
          label,
          current: shown(now),
          proposed,
          kind: "command",
          widens: proposed !== null && proposed !== shown(now),
          ...(next ? { pin: next.pin, note: UNPINNED } : {}),
        });
      };
      // What would run, unchanged, shown all the same for the kind proposed.
      const same = (label: string, value: string | null, kind?: ProposalField["kind"]) =>
        fields.push({ label, current: value, proposed: value, ...(kind ? { kind } : {}) });
      if (input.custom !== undefined) await command("Custom command", input.custom, was.custom);
      else if (input.kind === "custom" && was.custom) {
        same("Custom command", shown(was.custom), "command");
      }
      const worktree = input.kind === "worktree";
      if (w?.where !== undefined) {
        fields.push({
          label: "Worktree folder",
          current: was.worktree.where,
          proposed: w.where,
          kind: "path",
        });
      } else if (worktree) same("Worktree folder", was.worktree.where, "path");
      if (w?.branch !== undefined) {
        fields.push({ label: "Branch", current: was.worktree.branch, proposed: w.branch });
      } else if (worktree) same("Branch", was.worktree.branch);
      if (w?.base !== undefined) {
        fields.push({ label: "Base branch", current: was.worktree.base, proposed: w.base });
      } else if (worktree) same("Base branch", was.worktree.base);
      if (w?.setup !== undefined) await command("Setup command", w.setup, was.worktree.setup);
      else if (worktree && was.worktree.setup) {
        same("Setup command", shown(was.worktree.setup), "command");
      }
      return { title: "Workspace setting", fields };
    },
    withPins: (input, fields) => {
      const pin = (label: string) => fields.find((f) => f.label === label)?.pin;
      const custom = pin("Custom command");
      const setup = pin("Setup command");
      return {
        ...input,
        expectPins: { ...(custom ? { custom } : {}), ...(setup ? { setup } : {}) },
      };
    },
  },
  run: async (input, ctx) => {
    const root = await projectRoot(ctx, input.projectId);
    const store = storeOf(ctx);
    const was = store.setting(input.projectId);
    const w = input.worktree ?? {};
    const next: StoredSetting = {
      kind: input.kind,
      worktree: {
        where: w.where ?? was.worktree.where,
        branch: w.branch ?? was.worktree.branch,
        base: w.base !== undefined ? w.base : was.worktree.base,
        setup: was.worktree.setup,
      },
      custom: was.custom,
      pins: { ...was.pins },
    };
    await checkTemplates(root, next.worktree);
    if (w.setup !== undefined) {
      if (w.setup === null) {
        next.worktree.setup = null;
        delete next.pins.setup;
      } else {
        const p = await pinned(w.setup, "setup command");
        expectPin(input.expectPins?.setup, p.pin, "setup command");
        next.worktree.setup = p.command;
        next.pins.setup = p.pin;
      }
    } else if (next.worktree.setup && input.confirm) {
      // The person confirms the file as it is now (it changed since they set it).
      const { command, args } = next.worktree.setup;
      next.pins.setup = (await pinned([command, ...args], "setup command")).pin;
    }
    if (input.custom !== undefined) {
      if (input.custom === null) {
        next.custom = null;
        delete next.pins.custom;
      } else {
        const p = await pinned(input.custom, "custom command");
        expectPin(input.expectPins?.custom, p.pin, "custom command");
        next.custom = p.command;
        next.pins.custom = p.pin;
      }
    } else if (next.custom && input.confirm) {
      const { command, args } = next.custom;
      next.pins.custom = (await pinned([command, ...args], "custom command")).pin;
    }
    if (next.kind === "custom" && !next.custom) {
      throw new VerbFailure("custom needs a command");
    }
    store.setSetting(input.projectId, next, new Date().toISOString());
    const out = await settingOf(ctx, input.projectId);
    emit(ctx, { type: "workspaces.setting", projectId: input.projectId, setting: out });
    return { setting: out };
  },
});

export { DEFAULT_WORKTREE };
