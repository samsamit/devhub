import { defineVerb, VerbFailure, type ProposalField, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { branchesOf, connectionOf, pickBranch, pickRemote, remotesOf } from "../connection.ts";
import {
  ConnectionLine,
  EVERY_MAX,
  EVERY_MIN,
  OnProblem,
  SyncProject,
  type Setting,
} from "../contract.ts";
import type { Engine } from "../engine.ts";
import { projectIn } from "../projects.ts";
import { plain, repoOf, Stop, withoutSignIn } from "../git.ts";

const projectId = z.string().min(1).describe("The project (an id from projects.list).");

/** A git answer that stops a sync is the caller's to read here. */
const asked = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Stop) throw new VerbFailure(error.message);
    throw error;
  }
};

const topOf = async (ctx: VerbContext, id: string) => {
  const project = await projectIn(ctx, id);
  const repo = await repoOf(project.path);
  if (!repo) throw new VerbFailure(`${project.path} isn't in a git work tree`);
  return { project, top: repo.top };
};

export const options = defineVerb({
  name: "sync.options",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "What a project's sync setting can be: the repo's remotes and local branches, the ones " +
    "sync.setSetting picks when they are left out, and the repo's own git config the setting " +
    "would pin for a remote (where git connects and what it runs). Reads the folder only; " +
    "nothing is fetched.",
  input: z.object({
    projectId,
    remote: z.string().optional().describe("The remote to read the connection of; the default's."),
  }),
  output: z.object({
    repo: z
      .boolean()
      .describe("Whether the project folder is in a git repo; false: all else is empty."),
    remotes: z
      .array(z.object({ name: z.string(), url: z.string() }))
      .describe("The repo's remotes, each URL without its user and password."),
    branches: z.array(z.string()).describe("The local branches, the latest used first."),
    remote: z.string().nullable().describe("The remote it picks by itself; null: it can't tell."),
    branch: z.string().nullable().describe("The branch it picks by itself; null: it can't tell."),
    connection: z.array(ConnectionLine).describe("The config the setting would pin."),
    pin: z.string().nullable().describe("That config's hash; null without a remote."),
  }),
  run: (input, ctx) =>
    asked(async () => {
      const repo = await repoOf((await projectIn(ctx, input.projectId)).path);
      if (!repo) {
        return {
          repo: false,
          remotes: [],
          branches: [],
          remote: null,
          branch: null,
          connection: [],
          pin: null,
        };
      }
      const { top } = repo;
      const remotes = await remotesOf(top);
      const remote = await pickRemote(top);
      const branches = await branchesOf(top);
      const about = input.remote ?? remote;
      const connection = about ? await connectionOf(top, about) : null;
      return {
        repo: true,
        remotes: [...remotes].map(([name, url]) => ({ name, url: plain(withoutSignIn(url)) })),
        branches,
        remote,
        branch: await pickBranch(top, about, branches),
        connection: connection?.lines ?? [],
        pin: connection?.pin ?? null,
      };
    }),
});

const Input = z.object({
  projectId,
  on: z.boolean().optional().describe("Whether dev-hub syncs the branch by itself."),
  remote: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe("The remote's name; null: the one sync.options picks."),
  branch: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe("The local branch, the same name on the remote; null: the main branch."),
  everyMinutes: z
    .number()
    .int()
    .min(EVERY_MIN)
    .max(EVERY_MAX)
    .optional()
    .describe(`Minutes between syncs, ${EVERY_MIN} to ${EVERY_MAX}.`),
  rebase: z
    .boolean()
    .optional()
    .describe("Replay local commits on the remote's new ones when every one applies cleanly."),
  onProblem: OnProblem.optional().describe("ask the person, or agent: a session looks first."),
  expectPin: z
    .string()
    .optional()
    .meta({ internal: true })
    .describe("The connection's hash the person saw; another one is refused."),
});

type Next = { setting: Setting; pin: string | null };

/** The setting a call makes, resolved and checked; nothing is stored. */
async function nextSetting(
  engine: Engine,
  input: z.infer<typeof Input>,
  ctx: VerbContext,
): Promise<Next> {
  const was = engine.stored(input.projectId);
  const setting: Setting = {
    ...was.setting,
    on: input.on ?? was.setting.on,
    everyMinutes: input.everyMinutes ?? was.setting.everyMinutes,
    rebase: input.rebase ?? was.setting.rebase,
    onProblem: input.onProblem ?? was.setting.onProblem,
    ...(input.remote === undefined ? {} : { remote: input.remote }),
    ...(input.branch === undefined ? {} : { branch: input.branch }),
  };
  // Off and naming nothing: the folder needn't even be a repo.
  if (!setting.on && input.remote === undefined && input.branch === undefined) {
    return { setting, pin: was.pin };
  }
  const { top } = await topOf(ctx, input.projectId);
  const remotes = await remotesOf(top);
  const branches = await branchesOf(top);
  setting.remote ??= await pickRemote(top);
  if (!setting.remote) {
    throw new VerbFailure(
      remotes.size === 0
        ? "the repo has no remote to sync with"
        : `name the remote: ${[...remotes.keys()].map((r) => plain(r)).join(", ")}`,
    );
  }
  if (!remotes.has(setting.remote)) {
    throw new VerbFailure(`the repo has no remote ${plain(setting.remote)}`);
  }
  setting.branch ??= await pickBranch(top, setting.remote, branches);
  if (!setting.branch) throw new VerbFailure("name the branch: there is no main or master");
  if (!branches.includes(setting.branch)) {
    throw new VerbFailure(`there is no local branch ${plain(setting.branch)}`);
  }
  const { lines, pin } = await connectionOf(top, setting.remote);
  return { setting: { ...setting, connection: lines }, pin };
}

/** A change the shown values can't tell: a password, a header, the end of a long value. */
function hiddenField(
  was: { setting: Setting; pin: string | null },
  next: Setting,
  pin: string | null,
): ProposalField[] {
  const hides = [...was.setting.connection, ...next.connection].some((l) => l.hidden);
  if (was.pin === null || was.pin === pin || !hides) return [];
  return [
    {
      label: "Hidden parts of the git config",
      current: "as you saved them",
      proposed: "may have changed",
      widens: true,
      note: "Passwords and headers aren't shown, so dev-hub can't show how they differ.",
    },
  ];
}

const onOff = (value: boolean) => (value ? "on" : "off");
const everyText = (minutes: number) => `${minutes} minutes`;
const problemText = { ask: "ask me", agent: "start a session to look into it" } as const;

/** Each key of the connection as one field: its values now pinned and as they would be. */
function connectionFields(was: Setting, next: Setting): ProposalField[] {
  const valuesOf = (lines: readonly ConnectionLine[], key: string) =>
    lines
      .filter((l) => l.key === key)
      .map((l) => l.value)
      .join("\n") || null;
  const keys = new Set([...next.connection, ...was.connection].map((l) => l.key));
  return [...keys].map((key) => {
    const [current, proposed] = [valuesOf(was.connection, key), valuesOf(next.connection, key)];
    const url = /^remote\..*\.url$/.test(key);
    return {
      label: url ? "Remote's URL" : `Git config ${key}`,
      current,
      proposed,
      kind: url ? "text" : "command",
      widens: proposed !== null && proposed !== current,
      ...(url ? {} : { note: "From the repo's own git config: git uses it when it syncs." }),
    };
  });
}

export const setSetting = (engine: Engine) =>
  defineVerb({
    name: "sync.setSetting",
    scope: { project: "projectId" },
    risk: "write",
    // It lets dev-hub move the person's branch with their sign-in: theirs alone (spec 3).
    agents: false,
    description:
      "The person's alone: whether and how dev-hub keeps a project's branch in sync with its " +
      "remote. Left out, a value keeps what it was; remote and branch are picked and kept by " +
      "name the first time. Saving pins the repo's own git config that says where git connects " +
      "and what it runs (sync.options shows it); when that changes, sync stops until it is " +
      "saved again. Switched on, a sync runs at once. An agent proposes a change with " +
      "settings.propose. Emits sync.status.",
    input: Input,
    output: z.object({ project: SyncProject.describe("The project's sync as it is now.") }),
    proposable: {
      setting: (input) => `sync.setting:${input.projectId}`,
      describe: (input, ctx) =>
        asked(async () => {
          const stored = engine.stored(input.projectId);
          const was = stored.setting;
          const { setting: next, pin } = await nextSetting(engine, input, ctx);
          const fields: ProposalField[] = [
            {
              label: "Sync",
              current: onOff(was.on),
              proposed: onOff(next.on),
              widens: next.on && !was.on,
            },
            { label: "Branch", current: was.branch, proposed: next.branch },
            {
              label: "Remote",
              current: was.remote,
              proposed: next.remote,
              // Here, as the connection's own fields can all be missing (a remote of the global config).
              ...(pin ? { pin } : {}),
            },
            ...connectionFields(was, next),
            ...hiddenField(stored, next, pin),
            {
              label: "Every",
              current: everyText(was.everyMinutes),
              proposed: everyText(next.everyMinutes),
            },
            {
              label: "Rebase local commits when clean",
              current: onOff(was.rebase),
              proposed: onOff(next.rebase),
              widens: next.rebase && (!was.rebase || !was.on),
            },
            {
              label: "When it can't sync",
              current: problemText[was.onProblem],
              proposed: problemText[next.onProblem],
              widens: next.onProblem === "agent" && was.onProblem !== "agent",
            },
          ];
          return { title: "Branch sync", fields };
        }),
      withPins: (input, fields) => {
        const pin = fields.find((f) => f.pin)?.pin;
        return pin ? { ...input, expectPin: pin } : input;
      },
    },
    run: (input, ctx) =>
      asked(async () => {
        const project = await projectIn(ctx, input.projectId);
        const { setting, pin } = await nextSetting(engine, input, ctx);
        if (input.expectPin !== undefined && input.expectPin !== pin) {
          throw new VerbFailure(
            "how the repo connects to its remote changed since you saw it; look at it again. " +
              "Nothing was set",
          );
        }
        return { project: engine.set(project, setting, pin) };
      }),
  });
