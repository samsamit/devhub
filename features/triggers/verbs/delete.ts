import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import type { Notice, TriggersEvent } from "../contract.ts";
import type { Engine } from "../engine.ts";
import { createStore } from "../store.ts";
import { isAgent, mustNameProject, projectId, triggerId, triggerIn } from "../triggers.ts";

export const remove = (engine: Engine) =>
  defineVerb({
    name: "triggers.delete",
    scope: { project: "projectId" },
    risk: "approve",
    description:
      "Deletes a trigger with its runs, its notices and what waits for it: what it did stays. " +
      "The user's alone. Emits triggers.removed.",
    input: z.object({ projectId, triggerId }),
    output: z.object({ deleted: z.boolean().describe("Whether it existed.") }),
    run: async (input, ctx) => {
      const store = createStore(ctx.db);
      const t = triggerIn(store, input.projectId, input.triggerId);
      await engine.cancel(t.id, "the trigger was deleted");
      if (!store.remove(t.id)) return { deleted: false };
      ctx.emit({ type: "triggers.removed", id: t.id, projectId: t.projectId });
      engine.arm();
      return { deleted: true };
    },
  });

/** A dismissed notice goes out as the notice itself, so every window drops its card. */
const told = (ctx: VerbContext, notice: Notice) =>
  ctx.emit({ type: "triggers.notice", notice } satisfies TriggersEvent);

export const dismiss = defineVerb({
  name: "triggers.dismiss",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Dismisses what a trigger told the user (its card in Needs you): one notice by noticeId, " +
    "or all of a trigger's by triggerId (notices of one trigger fold into one card). Reads " +
    "nothing else and changes nothing the trigger does. Returns how many were dismissed.",
  input: z.object({
    projectId,
    noticeId: z.string().min(1).optional().describe("One notice (from triggers.list)."),
    triggerId: triggerId.optional().describe("Instead: every notice of this trigger."),
  }),
  output: z.object({ dismissed: z.number().int().describe("How many notices were dismissed.") }),
  run: async (input, ctx) => {
    mustNameProject(ctx, input.projectId);
    const store = createStore(ctx.db);
    const at = new Date().toISOString();
    if (input.triggerId) {
      triggerIn(store, input.projectId, input.triggerId);
      const waiting = store.notices().filter((n) => n.triggerId === input.triggerId);
      const count = store.dismissAllOf(input.triggerId, at);
      for (const n of waiting) told(ctx, { ...n, dismissed: true });
      return { dismissed: count };
    }
    const notice = input.noticeId ? store.notice(input.noticeId) : undefined;
    // A notice is in the project of its item; the check is on that project (or the user's null).
    // An agent has no part in what an all-projects trigger (the person's) tells.
    const mine = notice && store.get(notice.triggerId)?.projectId !== null;
    if (
      !notice ||
      (input.projectId !== null && notice.projectId !== input.projectId) ||
      (isAgent(ctx) && !mine)
    ) {
      throw new VerbFailure(`there is no notice ${input.noticeId ?? ""} in that project`);
    }
    const done = store.dismiss(notice.id, at);
    if (done) told(ctx, { ...notice, dismissed: true });
    return { dismissed: done ? 1 : 0 };
  },
});
