// workspaces.app (docs/specs/workspace-app.md 3): a project's (or one
// ticket's) workspace apps, answered from memory; only stale readings ask the
// custom command's status again, at most 3 at a time per project, one run per
// workspace at a time however many callers ask.

import { defineVerb, type VerbContext } from "@dev-hub/core";
import { existsSync } from "node:fs";
import { z } from "zod";
import { appEra, askOnce, inPlace, readingOf, recordAppFailure, stale } from "../app.ts";
import { AppReading } from "../contract.ts";
import { call, customInput, customStatus, projectRoot, storeOf, ticketsIn } from "../workspaces.ts";

async function appsIn(
  ctx: VerbContext,
  projectId: string,
  o: { ticketId?: string; refresh?: boolean },
): Promise<AppReading[]> {
  const store = storeOf(ctx);
  const s = store.setting(projectId);
  if (s.kind !== "custom" || !s.custom) return [];
  const all = store
    .list(projectId)
    .filter((w) => w.kind === "custom" && (!o.ticketId || w.ticketId === o.ticketId));
  if (!all.length) return [];
  const refresh = o.refresh === true;
  const maybe = all.filter((w) => stale(w.id, refresh));
  if (maybe.length) {
    const since = appEra(projectId);
    // A folder that is gone has no app to ask about; said, so Check again shows something.
    for (const w of maybe.filter((x) => !existsSync(x.path))) {
      recordAppFailure(ctx, w, since, "the workspace's folder is gone");
    }
    const tickets = await ticketsIn(ctx, projectId);
    // Without a ticket named, a done ticket's app isn't asked about; its last reading stands.
    const due = maybe.filter(
      (w) => existsSync(w.path) && (o.ticketId || tickets.get(w.ticketId)?.category !== "done"),
    );
    const root = due.length ? await projectRoot(ctx, projectId) : "";
    // One run per workspace for every caller, at most 3 per project for every caller; freshness
    // is asked again once a place is free, as another caller's run may have answered meanwhile.
    await Promise.all(
      due.map((w) =>
        askOnce(w.id, () =>
          inPlace(projectId, async () => {
            if (!stale(w.id, refresh)) return;
            const t = tickets.get(w.ticketId) ?? { id: w.ticketId, key: w.ticketKey, title: "" };
            await customStatus(s, customInput(root, projectId, t, w), { ctx, w });
          }),
        ),
      ),
    );
  }
  return all.map(readingOf);
}

export const app = defineVerb({
  name: "workspaces.app",
  scope: { project: "projectId", lists: "projects" },
  risk: "read",
  description:
    "What each custom workspace of the project (or of one ticket) serves for the person to " +
    "open, as the project's workspace command says in its status answer: state (stopped, " +
    "starting, running, failed), a detail and its URLs, with when it was checked; current is " +
    "false when the last check failed (error says why) and app is the last state known. Answered " +
    "from memory; the command is asked again only when the reading is older than a minute (10 " +
    "seconds while starting, 10 minutes for a command that reports no app); refresh asks now, " +
    "but not within 5 seconds of the last check. Without ticketId, done tickets aren't asked " +
    "about. Every project's, or one's with projectId; projects whose workspaces aren't custom " +
    "are left out. Side effect: may run the project's workspace command (its status), at most " +
    "3 at a time per project. Emits workspaces.app on a change.",
  input: z.object({
    projectId: z.string().min(1).optional().describe("The project (an id from projects.list)."),
    ticketId: z.string().min(1).optional().describe("Only this ticket's (its id)."),
    refresh: z.boolean().optional().describe("Ask the command now (the person's Check again)."),
  }),
  output: z.object({
    projects: z
      .array(
        z.object({
          id: z.string().describe("The project's id."),
          apps: z.array(AppReading).describe("Its workspaces' apps, oldest workspace first."),
        }),
      )
      .describe("The projects with custom workspaces."),
  }),
  run: async (input, ctx) => {
    const ids = input.projectId
      ? [input.projectId]
      : (
          await call<{ projects: { id: string }[] }>(ctx, "projects.list", { includeHidden: true })
        ).projects.map((p) => p.id);
    const all = await Promise.all(
      ids.map(async (id) => ({ id, apps: await appsIn(ctx, id, input) })),
    );
    return { projects: all.filter((p) => p.apps.length > 0) };
  },
});
