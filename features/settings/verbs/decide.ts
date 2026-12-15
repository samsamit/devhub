// The person's answers to a proposal: approve (an approve verb) and decline
// (`agents: false`). Core refuses both to every agent caller: in-session
// tools, `devhub mcp` and the `devhub` CLI.

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Proposal, type Result } from "../contract.ts";
import {
  emit,
  expireDue,
  hashOf,
  iso,
  onlyCurrentMoved,
  mustWait,
  prepare,
  proposalIn,
  storeOf,
  tell,
  titles,
  type SettingsRuntime,
} from "../proposals.ts";

const projectId = z.string().min(1).describe("The proposal's project.");
const proposalId = z.string().min(1).describe("The waiting proposal.");

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const approve = (rt: SettingsRuntime) =>
  defineVerb({
    name: "settings.approve",
    scope: { project: "projectId" },
    risk: "approve",
    description:
      "The person approves a waiting proposal at the revision and hash they were shown. " +
      "dev-hub describes every call again and refuses when the proposal was revised or a " +
      "value it shows changed since (the card then shows the new diff); otherwise it makes " +
      "each call as the person, in order, and stops at the first that fails, with no retry. " +
      "The proposer hears the result. Agents can't call it.",
    input: z.object({
      projectId,
      proposalId,
      revision: z.number().int().min(1).describe("The revision the person saw."),
      hash: z.string().min(1).describe("The proposal's hash the person saw."),
    }),
    output: z.object({ proposal: Proposal.describe("The proposal, approved, with its results.") }),
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const store = storeOf(ctx);
      const p = proposalIn(store, input.projectId, input.proposalId);
      mustWait(rt, p);
      if (input.revision !== p.revision) {
        throw new VerbFailure(
          `the proposal was revised (revision ${p.revision}, you saw ${input.revision}): ` +
            "look at the new revision and approve that",
        );
      }
      if (input.hash !== p.hash) {
        throw new VerbFailure("the proposal changed since it was shown: look at it again");
      }
      if (p.stale) throw new VerbFailure(`it can't be approved as it stands: ${p.stale}`);
      rt.applying.add(p.id);
      const at = { revision: p.revision, hash: p.hash };
      try {
        // What the person saw must still be what the calls change.
        const live = await prepare(ctx, p.projectId, p.calls, { requireChange: false });
        if (!live.changes) {
          const done = store.decide(p.id, "obsolete", iso(rt), { expect: at });
          if (!done) throw new VerbFailure("the proposal changed meanwhile: look at it again");
          emit(ctx, done);
          void tell(
            rt,
            ctx,
            done,
            `[settings] Your proposal ${done.id} (${titles(done)}) is obsolete: every value ` +
              "was already as proposed when the person approved it. Nothing changed.",
            { wake: false },
          );
          return { proposal: done };
        }
        const now = hashOf(p.id, p.revision, live.calls, live.shown);
        if (now !== p.hash) {
          if (onlyCurrentMoved(p.shown, live.shown)) {
            const reshown = store.reshow(p.id, at, live.shown, now, iso(rt));
            if (reshown) emit(ctx, reshown);
            throw new VerbFailure(
              "a current value changed since the proposal was shown: nothing was applied; " +
                "the card shows what it would change now",
            );
          }
          const why =
            "what it would set changed since it was proposed (a command's file, or how a " +
            "value reads now); its agent must revise it";
          const stale = store.markStale(p.id, at, why, iso(rt));
          if (stale) {
            emit(ctx, stale);
            void tell(
              rt,
              ctx,
              stale,
              `[settings] Your proposal ${stale.id} (${titles(stale)}) can't be approved: ${why} ` +
                "(settings.reviseProposal with the same calls shows the person the new values).",
              { wake: false },
            );
          }
          throw new VerbFailure(`nothing was applied: ${why}`);
        }
        const results: Result[] = [];
        let failed = false;
        for (const [i, call] of p.calls.entries()) {
          if (failed) {
            results.push({ verb: call.verb, status: "skipped" });
            continue;
          }
          // A verb that pins a command gets the pins the person saw, so a file changed since fails.
          const pin = ctx.verb?.(call.verb)?.proposable?.withPins;
          const input = pin ? pin(call.input, live.shown[i]!.fields) : call.input;
          try {
            await ctx.call!(call.verb, input);
            results.push({ verb: call.verb, status: "applied" });
          } catch (error) {
            failed = true;
            results.push({ verb: call.verb, status: "failed", error: errorText(error) });
          }
        }
        const done = store.decide(p.id, "approved", iso(rt), { results, expect: at });
        if (!done) throw new VerbFailure("the proposal changed while it was applied");
        emit(ctx, done);
        const applied = results.filter((r) => r.status === "applied").length;
        const failure = results.find((r) => r.status === "failed");
        await tell(
          rt,
          ctx,
          done,
          `[settings] The person approved your proposal ${done.id} (${titles(done)}), ` +
            `revision ${done.revision}: ${applied} of ${results.length} call(s) applied` +
            (failure
              ? `; ${failure.verb} failed: ${failure.error}. The rest didn't run; nothing is retried.`
              : "."),
          { wake: true },
        );
        return { proposal: done };
      } finally {
        rt.applying.delete(p.id);
      }
    },
  });

export const decline = (rt: SettingsRuntime) =>
  defineVerb({
    name: "settings.decline",
    scope: { project: "projectId" },
    risk: "write",
    // The person's answer to an agent's proposal, as hiring.decline and rooms.decline are.
    agents: false,
    description:
      "The person declines a waiting proposal, with an optional reason. Nothing changes. The " +
      "reason stays on the proposal and goes as a message to the session that proposed it. " +
      "Agents can't call it.",
    input: z.object({
      projectId,
      proposalId,
      reason: z.string().max(2000).optional().describe("Why, for the agent that proposed it."),
    }),
    output: z.object({ proposal: Proposal.describe("The proposal, declined.") }),
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const store = storeOf(ctx);
      const p = proposalIn(store, input.projectId, input.proposalId);
      mustWait(rt, p);
      const why = input.reason?.trim() ? input.reason.trim() : null;
      const done = store.decide(p.id, "declined", iso(rt), { declineReason: why });
      if (!done) throw new VerbFailure("the proposal is no longer waiting");
      emit(ctx, done);
      const quoted = why
        ? `. Their reason (the person's words):\n${why
            .split("\n")
            .map((l) => `> ${l}`)
            .join("\n")}`
        : ", without a reason.";
      await tell(
        rt,
        ctx,
        done,
        `[settings] The person declined your proposal ${done.id} (${titles(done)}). Nothing ` +
          `changed${quoted}`,
        { wake: true },
      );
      return { proposal: done };
    },
  });
