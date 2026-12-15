import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Call, EXPIRES_MS, MAX_CALLS, MAX_REASON, MAX_WAITING, Proposal } from "../contract.ts";
import {
  forCaller,
  emit,
  expireDue,
  hashOf,
  iso,
  mustBeProposer,
  mustWait,
  prepare,
  proposalIn,
  sessionTitle,
  storeOf,
  tell,
  titles,
  type SettingsRuntime,
} from "../proposals.ts";

const projectId = z
  .string()
  .min(1)
  .describe("The project the proposal belongs to; a call that names a project must name this one.");
const proposalId = z
  .string()
  .min(1)
  .describe("The proposal (from settings.propose or settings.proposals).");
const calls = z
  .array(Call)
  .min(1)
  .max(MAX_CALLS)
  .describe(
    `The calls the person's approval makes, in order (1 to ${MAX_CALLS}): each a proposable ` +
      "verb (settings.proposable) and its exact input, checked against its schema now.",
  );
const reason = z
  .string()
  .trim()
  .min(1)
  .max(MAX_REASON)
  .describe("Why the change is wanted, for the person to read: what it fixes or allows.");

export const propose = (rt: SettingsRuntime) =>
  defineVerb({
    name: "settings.propose",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Proposes a change to settings only the person may make (a project's workspace " +
      "command, a schedule's looser mode, an agent's tool switch, the start mode…): one or " +
      "a few calls of proposable verbs (settings.proposable lists them with their inputs) " +
      "and your reason. Changes nothing: the person sees a card in this chat and in Needs " +
      "you with each value now and as proposed, commands verbatim and fields that widen " +
      "what agents may do marked, and approves, edits or declines it. Their approval makes " +
      "exactly those calls as the person; you hear the outcome (applied, declined with " +
      `their reason, expired after 7 days) as a message. A command you propose names a ` +
      "script in dev-hub's scripts folder ($DEV_HUB_HOME/scripts, scripts.list) by default. " +
      `At most ${MAX_WAITING} waiting per ` +
      "session; a newer proposal for the same setting replaces a waiting one. Revise with " +
      "settings.reviseProposal, withdraw with settings.withdrawProposal. Returns the " +
      "proposal (status waiting).",
    input: z.object({ projectId, calls, reason }),
    output: z.object({ proposal: Proposal.describe("The proposal, waiting.") }),
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const prepared = await prepare(ctx, input.projectId, input.calls);
      const proposerTitle = await sessionTitle(ctx);
      const store = storeOf(ctx);
      const session = ctx.session ?? null;
      const replaced = store
        .waitingSettings()
        .filter((w) => w.settings.some((s) => prepared.settings.includes(s)))
        .map((w) => store.get(w.id)!)
        .filter((w) => !rt.applying.has(w.id));
      const proposedBy = ctx.caller ?? "user";
      const own = replaced.filter(
        (w) => w.proposerSession === session && w.proposedBy === proposedBy,
      ).length;
      if (store.waitingBy(proposedBy, session) - own >= MAX_WAITING) {
        throw new VerbFailure(
          `${MAX_WAITING} of your proposals wait already: revise or withdraw one ` +
            "(settings.proposals lists them), or wait for the person",
        );
      }
      const at = iso(rt);
      // Nothing awaits between choosing what it replaces and storing both.
      const { named, gone } = store.tx(() => {
        const added = store.add(
          {
            projectId: input.projectId,
            ...prepared,
            reason: input.reason,
            proposedBy,
            proposerSession: session,
            proposerTitle,
            at,
            expiresAt: new Date(rt.now() + EXPIRES_MS).toISOString(),
          },
          (id, revision) => hashOf(id, revision, prepared.calls, prepared.shown),
        );
        const superseded = replaced.flatMap(
          (old) => store.decide(old.id, "superseded", at, { supersededBy: added.id }) ?? [],
        );
        return { named: added, gone: superseded };
      });
      for (const old of gone) {
        emit(ctx, old);
        if (old.proposerSession !== session) {
          await tell(
            rt,
            ctx,
            old,
            `[settings] Your proposal ${old.id} (${titles(old)}) was replaced by a newer ` +
              `proposal for the same setting from another session (${named.id}). Nothing changed.`,
            { wake: false },
          );
        }
      }
      return { proposal: forCaller(ctx, emit(ctx, named)) };
    },
  });

export const revise = (rt: SettingsRuntime) =>
  defineVerb({
    name: "settings.reviseProposal",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Revises a waiting proposal you made: new calls, a new reason, or both (left out, " +
      "each stays). Checked as at settings.propose, and the revision goes up, so the person " +
      "approves only the revision they saw. Only the session that proposed it may. Returns " +
      "the proposal.",
    input: z.object({
      projectId,
      proposalId,
      calls: calls.optional(),
      reason: reason.optional(),
    }),
    output: z.object({ proposal: Proposal.describe("The proposal at its new revision.") }),
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const store = storeOf(ctx);
      const old = proposalIn(store, input.projectId, input.proposalId);
      mustBeProposer(ctx, old);
      mustWait(rt, old);
      if (!input.calls && input.reason === undefined) {
        throw new VerbFailure("give calls, a reason or both");
      }
      const prepared = await prepare(ctx, old.projectId, input.calls ?? old.calls);
      // Checked again after the await, with nothing awaited before the write.
      mustWait(rt, old);
      const overlap = store
        .waitingSettings()
        .find((w) => w.id !== old.id && w.settings.some((k) => prepared.settings.includes(k)));
      if (overlap) {
        throw new VerbFailure(
          `another waiting proposal (${overlap.id}) changes the same setting: propose anew ` +
            "to replace it, or revise that one",
        );
      }
      const revision = old.revision + 1;
      const next = { ...prepared, reason: input.reason ?? old.reason, revision };
      const proposal = store.revise(
        old.id,
        next,
        hashOf(old.id, revision, prepared.calls, prepared.shown),
        iso(rt),
      );
      if (!proposal) throw new VerbFailure("the proposal changed meanwhile: read it again");
      return { proposal: forCaller(ctx, emit(ctx, proposal)) };
    },
  });

export const withdraw = (rt: SettingsRuntime) =>
  defineVerb({
    name: "settings.withdrawProposal",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Withdraws a waiting proposal you made, so the person no longer sees it waiting. Only " +
      "the session that proposed it may. Returns the proposal (status withdrawn).",
    input: z.object({ projectId, proposalId }),
    output: z.object({ proposal: Proposal.describe("The proposal, withdrawn.") }),
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const store = storeOf(ctx);
      const old = proposalIn(store, input.projectId, input.proposalId);
      mustBeProposer(ctx, old);
      mustWait(rt, old);
      const proposal = store.decide(old.id, "withdrawn", iso(rt));
      if (!proposal) throw new VerbFailure("the proposal is no longer waiting");
      return { proposal: forCaller(ctx, emit(ctx, proposal)) };
    },
  });
