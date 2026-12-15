// Which settings run which command (docs/specs/scripts.md 3), read through the verbs of the
// features that keep them (D8: no import, no table of theirs). A feature that is off is passed
// over. Each use knows how to re-pin itself and how to point its setting at another file,
// again only through that feature's own verb, called as the caller of the scripts verb.

import { devHubHome, VerbFailure, type VerbContext } from "@dev-hub/core";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { realDir, within } from "./folder.ts";

export const USE_KINDS = ["workspace", "trigger", "editor", "connector"] as const;
export const USE_STATES = ["pinned", "changed", "checked"] as const;

export const Use = z.object({
  id: z
    .string()
    .describe("The use's id, for scripts.repin and scripts.moveHere: workspace:<project>:custom."),
  kind: z.enum(USE_KINDS).describe("The setting that runs it."),
  label: z.string().describe("The setting in words: Workspace custom command, Trigger “Tidy”."),
  projectId: z.string().nullable().describe("Its project; null for one of all of dev-hub."),
  command: z.string().describe("The command's file, as set."),
  args: z.array(z.string()).describe("Its arguments, as set."),
  script: z
    .string()
    .nullable()
    .describe(
      "The script it runs, as it really is: the command when it is a script (#!), else the " +
        "first absolute argument naming one; null for a program alone.",
    ),
  inFolder: z.boolean().describe("Whether the script lies in the scripts folder."),
  state: z
    .enum(USE_STATES)
    .describe(
      "pinned: its files are as the user pinned them; changed: one differs, and what uses it " +
        "stays stopped until the user re-pins it; checked: not pinned (an editor outside " +
        "dev-hub's home), checked each run.",
    ),
  reason: z.string().nullable().describe("Why it is changed; null otherwise."),
  movable: z
    .boolean()
    .describe(
      "Whether Move here is offered: a script outside the folder, in the user's home, not in an app.",
    ),
});
export type Use = z.infer<typeof Use>;

/** A use with what changes it, through its owner's verb. */
export type HeldUse = Use & {
  repin: () => Promise<unknown>;
  repoint: (command: string, args: string[]) => Promise<unknown>;
};

const SCRIPT_ARG = /\.(m?js|cjs|ts|py|sh|rb|pl)$/i;
const real = (path: string) => realpath(path).catch(() => path);

/** Whether a file starts with `#!`. */
async function isScript(path: string): Promise<boolean> {
  const fd = await open(path, "r").catch(() => null);
  if (!fd) return false;
  try {
    const head = Buffer.alloc(2);
    await fd.read(head, 0, 2, 0);
    return head.toString("latin1") === "#!";
  } finally {
    await fd.close();
  }
}

/** The script a command runs (see Use.script), as its real path. */
export async function scriptOf(command: string, args: readonly string[]): Promise<string | null> {
  if (await isScript(command)) return real(command);
  for (const arg of args) {
    if (!isAbsolute(arg)) continue;
    const s = await stat(arg).catch(() => null);
    if (s?.isFile() && (SCRIPT_ARG.test(arg) || s.mode & 0o111)) return real(arg);
  }
  return null;
}

/** `command` and `args` with the file `from` (a real path) replaced by `to`. */
export async function repointed(
  command: string,
  args: readonly string[],
  from: string,
  to: string,
): Promise<{ command: string; args: string[] }> {
  if ((await real(command)) === from) return { command: to, args: [...args] };
  const out = [...args];
  for (let i = 0; i < out.length; i++) {
    if (isAbsolute(out[i]!) && (await real(out[i]!)) === from) {
      out[i] = to;
      return { command, args: out };
    }
  }
  throw new VerbFailure("the command no longer names that file");
}

type Draft = Omit<Use, "script" | "inFolder" | "movable"> & Omit<HeldUse, keyof Use>;

async function complete(draft: Draft, folder: string): Promise<HeldUse> {
  const script = await scriptOf(draft.command, draft.args);
  const inFolder = script !== null && within(script, folder);
  const home = await real(homedir());
  const movable = script !== null && !inFolder && within(script, home) && !/\.app\//.test(script);
  return { ...draft, script, inFolder, movable };
}

type Call = <T>(name: string, input: unknown) => Promise<T>;

type Setting = {
  kind: string;
  worktree: { setup: { command: string; args: string[] } | null };
  custom: { command: string; args: string[] } | null;
  stopped: string | null;
};

function workspaceUses(call: Call, projectId: string, s: Setting): Draft[] {
  const out: Draft[] = [];
  const add = (which: "custom" | "setup", c: { command: string; args: string[] }) => {
    const name = which === "custom" ? "custom command" : "setup command";
    const changed = s.stopped?.includes(name) ? s.stopped : null;
    out.push({
      id: `workspace:${projectId}:${which}`,
      kind: "workspace",
      label: which === "custom" ? "Workspace custom command" : "Worktree setup command",
      projectId,
      command: c.command,
      args: c.args,
      state: changed ? "changed" : "pinned",
      reason: changed,
      repin: () => call("workspaces.setSetting", { projectId, kind: s.kind, confirm: true }),
      repoint: (command, args) =>
        call(
          "workspaces.setSetting",
          which === "custom"
            ? { projectId, kind: s.kind, custom: [command, ...args] }
            : { projectId, kind: s.kind, worktree: { setup: [command, ...args] } },
        ),
    });
  };
  // Only what runs with the kind set: a custom command kept under worktree doesn't run.
  if (s.kind === "custom" && s.custom) add("custom", s.custom);
  if (s.kind === "worktree" && s.worktree.setup) add("setup", s.worktree.setup);
  return out;
}

type CommandState = {
  actionId: string;
  command: string | null;
  args: string[];
  state: "pinned" | "changed" | "notSet";
  reason?: string;
};

async function triggerUses(call: Call, projectId: string | null): Promise<Draft[]> {
  const { triggers } = await call<{
    triggers: { id: string; name: string; projectId: string | null; actions: { type: string }[] }[];
  }>("triggers.list", projectId === null ? {} : { projectId });
  const out: Draft[] = [];
  for (const t of triggers) {
    if (t.projectId !== projectId || !t.actions.some((a) => a.type === "script")) continue;
    const { commands } = await call<{ commands: CommandState[] }>("triggers.get", {
      projectId,
      triggerId: t.id,
    });
    for (const c of commands) {
      if (!c.command) continue;
      const command = c.command;
      out.push({
        id: `trigger:${projectId ?? "all"}:${t.id}:${c.actionId}`,
        kind: "trigger",
        label: `Trigger “${t.name}”`,
        projectId,
        command,
        args: c.args,
        state: c.state === "changed" ? "changed" : "pinned",
        reason: c.state === "changed" ? (c.reason ?? "a file changed since it was pinned") : null,
        // The same command again re-pins it; a trigger that was on pauses for the user's approval.
        repin: () =>
          call("triggers.setCommand", {
            projectId,
            triggerId: t.id,
            actionId: c.actionId,
            command,
            args: c.args,
          }),
        repoint: (next, args) =>
          call("triggers.setCommand", {
            projectId,
            triggerId: t.id,
            actionId: c.actionId,
            command: next,
            args,
          }),
      });
    }
  }
  return out;
}

async function editorUse(call: Call): Promise<Draft[]> {
  const e = await call<{ command: string[] | null; source: string | null; changed: string | null }>(
    "projects.editor",
    {},
  );
  if (e.source !== "setting" || !e.command) return [];
  const [command, ...args] = e.command as [string, ...string[]];
  // projects pins the editor's files in dev-hub's home (the folder is in it), and only those.
  const home = await real(devHubHome());
  const pinned = (await scriptOf(command, args).then((s) => s !== null && within(s, home)))
    ? "pinned"
    : "checked";
  return [
    {
      id: "editor",
      kind: "editor",
      label: "Editor command",
      projectId: null,
      command,
      args,
      state: e.changed ? "changed" : pinned,
      reason: e.changed,
      repin: () => call("projects.setEditor", { command: e.command }),
      repoint: (next, rest) => call("projects.setEditor", { command: [next, ...rest] }),
    },
  ];
}

async function connectorUses(call: Call): Promise<Draft[]> {
  const { connections } = await call<{
    connections: {
      id: string;
      kind: string;
      label: string;
      state: string;
      stateText: string | null;
      values: Record<string, unknown>;
    }[];
  }>("connectors.connections", {});
  return connections
    .filter((c) => c.kind === "custom" && typeof c.values.command === "string")
    .map((c) => {
      const args = Array.isArray(c.values.args) ? (c.values.args as string[]) : [];
      return {
        id: `connector:${c.id}`,
        kind: "connector" as const,
        label: `Data connector “${c.label}”`,
        projectId: null,
        command: c.values.command as string,
        args,
        state: c.state === "changed" ? ("changed" as const) : ("pinned" as const),
        reason: c.state === "changed" ? (c.stateText ?? "its command changed") : null,
        // An edit with no values confirms the command file as it is now.
        repin: () => call("connectors.edit", { id: c.id }),
        repoint: (command, rest) =>
          call("connectors.edit", { id: c.id, values: { ...c.values, command, args: rest } }),
      };
    });
}

export type Gathered = {
  projects: { id: string; name: string; uses: HeldUse[] }[];
  shared: HeldUse[];
};

/** Every use, read as `ctx`'s caller may read it. */
export async function gather(ctx: VerbContext): Promise<Gathered> {
  const call: Call = (name, input) => ctx.call!(name, input) as Promise<never>;
  const has = (name: string) => ctx.verb?.(name) !== undefined;
  const folder = await realDir();
  const { projects } = await call<{ projects: { id: string; name: string }[] }>("projects.list", {
    includeHidden: true,
  });
  const done = (drafts: Draft[]) => Promise.all(drafts.map((d) => complete(d, folder)));
  const out: Gathered = { projects: [], shared: [] };
  /** A source's uses; none when it refuses this caller (a tool switched off for an agent). */
  const from = async (name: string, read: () => Promise<Draft[]>): Promise<Draft[]> => {
    if (!has(name)) return [];
    try {
      return await read();
    } catch (error) {
      if (error instanceof VerbFailure) return [];
      throw error;
    }
  };
  for (const p of projects) {
    const drafts = [
      ...(await from("workspaces.setting", async () => {
        const { setting } = await call<{ setting: Setting }>("workspaces.setting", {
          projectId: p.id,
        });
        return workspaceUses(call, p.id, setting);
      })),
      ...(await from("triggers.list", () => triggerUses(call, p.id))),
    ];
    out.projects.push({ id: p.id, name: p.name, uses: await done(drafts) });
  }
  const shared: Draft[] = [
    // Triggers for all projects are the user's: an agent's call doesn't list them.
    ...(ctx.caller === "agent" ? [] : await from("triggers.list", () => triggerUses(call, null))),
    ...(await from("projects.editor", () => editorUse(call))),
    ...(await from("connectors.connections", () => connectorUses(call))),
  ];
  out.shared = await done(shared);
  return out;
}

/** One use by its id; a VerbFailure when nothing uses that id now. */
export async function useOf(ctx: VerbContext, id: string): Promise<HeldUse> {
  const all = await gather(ctx);
  const found = [...all.projects.flatMap((p) => p.uses), ...all.shared].find((u) => u.id === id);
  if (!found) throw new VerbFailure(`no command is set as ${id}; see scripts.list`);
  return found;
}

/** A use as verbs give it: without its functions. */
export const plain = ({ repin: _r, repoint: _p, ...use }: HeldUse): Use => use;
