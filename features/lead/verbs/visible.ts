import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import {
  createLeadStore,
  leadSessionState,
  listProjects,
  stampLeadProfile,
  type LeadEvent,
} from "../lead.ts";

const ProjectRef = z.object({
  id: z.string().describe("The project's id."),
  name: z.string().describe("Its display name."),
  path: z.string().describe("Its folder."),
});

export const visible = defineVerb({
  name: "lead.visible",
  // It names projects past any one session's reach; the lead's own tools may
  // still call it, as their scope verb.
  scope: "beyond",
  risk: "read",
  description:
    "Lists the projects the lead may see and act in (the user picks them with " +
    "lead.setVisible), and the lead's own project and session. The lead's tools refuse any " +
    "other project. A project removed from dev-hub drops out of the list.",
  input: z.object({}),
  output: z.object({
    projectIds: z.array(z.string()).describe("Ids of the projects the lead may see."),
    projects: z.array(ProjectRef).describe("Those projects, with names and folders."),
    lead: z
      .object({
        projectId: z.string().describe("The project the lead's own folder is registered as."),
        sessionId: z
          .string()
          .nullable()
          .describe("The lead's session; null before it started or once the user deleted it."),
        status: z
          .string()
          .nullable()
          .describe(
            "Its session's status as sessions.list gives it (starting, running, waiting, idle, " +
              "stopped, error); null without a session. sessions.upserted events carry changes.",
          ),
        unread: z
          .boolean()
          .optional()
          .describe(
            "True when the lead replied (a turn ended) while the person looked elsewhere, as " +
              "sessions.list's unread gives it.",
          ),
      })
      .nullable()
      .describe("The lead itself; null before lead.start first ran."),
  }),
  run: async (_input, ctx) => {
    const store = createLeadStore(ctx.db);
    const byId = new Map((await listProjects(ctx)).map((p) => [p.id, p]));
    const projects = store.visible().flatMap((id) => {
      const p = byId.get(id);
      return p ? [{ id: p.id, name: p.name, path: p.path }] : [];
    });
    const projectId = store.projectId();
    const session = projectId ? await leadSessionState(ctx) : null;
    return {
      projectIds: projects.map((p) => p.id),
      projects,
      lead: projectId
        ? {
            projectId,
            sessionId: session?.id ?? null,
            status: session?.status ?? null,
            unread: session?.unread ?? false,
          }
        : null,
    };
  },
});

export const setVisible = defineVerb({
  name: "lead.setVisible",
  risk: "approve",
  description:
    "Sets which projects the lead may see and act in, replacing the list. It applies to the " +
    "lead's next tool call, without a restart. The lead's own folder can't be one of them. " +
    "Choosing what the lead may reach is the user's call: agents can't call it.",
  input: z.object({
    projectIds: z
      .array(z.string().min(1))
      .describe("Every project the lead may see (ids from projects.list); [] for none."),
  }),
  output: z.object({
    projectIds: z.array(z.string()).describe("The projects the lead may see now."),
  }),
  // An agent may propose it (settings.propose, ADR 0016); each project added widens.
  proposable: {
    setting: () => "lead.visible",
    describe: async ({ projectIds }, ctx) => {
      const store = createLeadStore(ctx.db);
      const projects = await listProjects(ctx);
      // Two projects of one name read as their paths too, so a swap shows on the card.
      const named = (p: (typeof projects)[number]) =>
        projects.filter((q) => q.name === p.name).length > 1 ? `${p.name} (${p.path})` : p.name;
      const names = new Map(projects.map((p) => [p.id, named(p)]));
      for (const id of projectIds) {
        if (id === store.projectId() || !names.has(id)) {
          throw new VerbFailure(`there is no project with id "${id}" the lead may see`);
        }
      }
      const now = store.visible();
      const list = (ids: readonly string[]) =>
        ids.length === 0
          ? "none"
          : [...new Set(ids)]
              .map((id) => names.get(id) ?? id)
              .toSorted()
              .join(", ");
      return {
        title: "Projects the lead sees",
        fields: [
          {
            label: "Projects",
            current: list(now),
            proposed: list(projectIds),
            widens: projectIds.some((id) => !now.includes(id)),
            // Which projects the lead sees is the person's to know, not a proposer's.
            private: true,
          },
        ],
      };
    },
  },
  run: async ({ projectIds }, ctx) => {
    const store = createLeadStore(ctx.db);
    const known = new Set((await listProjects(ctx)).map((p) => p.id));
    for (const id of projectIds) {
      // Checked first: its folder is hidden, so projects.list doesn't know it.
      if (id === store.projectId()) {
        throw new VerbFailure("the lead's own folder isn't a project it delegates to");
      }
      if (!known.has(id)) throw new VerbFailure(`there is no project with id "${id}"`);
    }
    const ids = [...new Set(projectIds)];
    store.setVisible(ids);
    // Its prompt's index of project notes lists only the projects it sees.
    await stampLeadProfile(ctx);
    ctx.emit({ type: "lead.visibleChanged", projectIds: ids } satisfies LeadEvent);
    return { projectIds: ids };
  },
});
