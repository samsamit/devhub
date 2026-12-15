import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { CheckedCheckout, Checkout } from "../contract.ts";
import { checkedCheckout, checkOut, checkoutOf, removeCheckout as take } from "../checkouts.ts";
import { emit, projectRoot, sessionsIn, storeOf } from "../workspaces.ts";

const projectId = z.string().min(1).describe("The project (an id from projects.list).");
const checkoutId = z.string().min(1).describe("The checkout (an id from workspaces.checkouts).");

export const checkout = defineVerb({
  name: "workspaces.checkout",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Puts the files of a commit the project's repo already has in a folder of their own, for " +
    "reading (pulls.startSession calls it for a pull request's head): a git worktree at " +
    ".claude/worktrees/<name>-<short sha>, on no branch. One per commit: an existing one is " +
    "reused, and refused once files in it changed. Nothing in it runs: no setup command, hook or git filter (a Git LFS file is its " +
    "pointer), symlinks are text files, and .claude/, .mcp.json and CLAUDE.md are left out " +
    "(`git show <commit>:<path>` reads them). It fetches nothing. No session can be started " +
    "inside it. Emits workspaces.checkoutUpserted when it makes one.",
  input: z.object({
    projectId,
    name: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,40}$/, "a name is lower-case letters, digits and -")
      .describe("What the folder's name starts with (pr-12)."),
    label: z.string().trim().min(1).max(300).describe("What it is, shown to the person."),
    commit: z
      .string()
      .regex(/^[0-9a-f]{40}$/, "a commit is its full sha, 40 hex characters")
      .describe("The commit's full sha (40 hex)."),
  }),
  output: z.object({ checkout: Checkout.describe("The checkout.") }),
  run: async (input, ctx) => ({ checkout: await checkOut(ctx, input) }),
});

export const holdCheckout = defineVerb({
  name: "workspaces.holdCheckout",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Notes that a session of the project reads a checkout, so it isn't removed while that " +
    "session is live. Several may read one; a removed session is forgotten. Emits " +
    "workspaces.checkoutUpserted.",
  input: z.object({
    projectId,
    checkoutId,
    sessionId: z.string().min(1).describe("The session (sessions.list)."),
  }),
  output: z.object({ checkout: Checkout.describe("The checkout.") }),
  run: async (input, ctx) => {
    const held = checkoutOf(ctx, input.projectId, input.checkoutId);
    const sessions = await sessionsIn(ctx, input.projectId);
    if (!sessions.some((s) => s.id === input.sessionId)) {
      throw new VerbFailure(
        `there is no session "${input.sessionId}" in project ${input.projectId}`,
      );
    }
    storeOf(ctx).hold(held.id, input.sessionId);
    emit(ctx, { type: "workspaces.checkoutUpserted", checkout: held });
    return { checkout: held };
  },
});

export const checkouts = defineVerb({
  name: "workspaces.checkouts",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "The project's checkouts (commits put in a folder for reading, such as a pull request " +
    "under review), with their checks: status (ok, missing, broken), uncommitted changes and " +
    "the live session reading each. Tickets' workspaces are workspaces.list's.",
  input: z.object({ projectId }),
  output: z.object({ checkouts: z.array(CheckedCheckout).describe("Oldest first.") }),
  run: async (input, ctx) => {
    await projectRoot(ctx, input.projectId);
    const sessions = await sessionsIn(ctx, input.projectId);
    const all = storeOf(ctx).checkouts(input.projectId);
    return { checkouts: await Promise.all(all.map((c) => checkedCheckout(ctx, c, sessions))) };
  },
});

export const removeCheckout = defineVerb({
  name: "workspaces.removeCheckout",
  scope: { project: "projectId" },
  // Deleting a folder is the person's call, as workspaces.remove.
  risk: "approve",
  description:
    "The person's call: removes a checkout's folder. Refused while a live session reads it, " +
    "with uncommitted changes (untracked files included) or with commits of its own that no " +
    "branch has. Emits workspaces.checkoutRemoved.",
  input: z.object({ projectId, checkoutId }),
  output: z.object({ removed: z.boolean().describe("Always true; a refusal fails the call.") }),
  run: async (input, ctx) => {
    await take(ctx, input.projectId, input.checkoutId);
    return { removed: true };
  },
});
