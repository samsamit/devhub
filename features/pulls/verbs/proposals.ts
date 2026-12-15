// Proposed GitHub actions (docs/specs/pr-proposals.md, ADR 0019): an agent proposes what to
// write on a PR (comments, one review with line comments, replies, resolves); the person
// approves, with their edits, or declines. Approve is an approve verb and decline is
// `agents: false`: core refuses both to every agent caller. Approval sends through send.ts,
// the path the person's own write verbs take.

import { randomUUID } from "node:crypto";
import { defineVerb, VerbFailure, type Clock, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { readDetail } from "../detail.ts";
import type { PrDetail, ReviewThread } from "../detail-types.ts";
import { readFiles } from "../files.ts";
import { GhError, type Runner } from "../gh.ts";
import type { Poller } from "../poller.ts";
import {
  Approved,
  Proposal,
  ReviewEvent,
  STATUSES,
  type Action,
  type SentAction,
  type ThreadRef,
} from "../proposal-contract.ts";
import { contextOf } from "../proposal-lines.ts";
import { bodiesOf, tangled, textFlags, TEXTS_MAX } from "../text-flags.ts";
import {
  applyEdits,
  asOfNow,
  changesOf,
  createProposalStore,
  emit,
  expireDue,
  hashOf,
  iso,
  LIFETIME_MS,
  mustBeProposer,
  mustWait,
  proposalOn,
  sessionTitle,
  tell,
  WAITING_MAX,
  type ProposalRuntime,
} from "../proposals.ts";
import type { Sender, Write } from "../send.ts";
import { body, COMMENTS_MAX, lineComment, oid, target, text, threadId } from "./write.ts";

/** At most this many actions in one proposal. */
export const ACTIONS_MAX = 10;
/** A review's whole JSON, as it goes on gh's stdin. */
const REVIEW_BYTES_MAX = 1_000_000;
const REASON_MAX = 2000;
const LAST_MAX = 600;

const ProposedAction = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("comment").describe("A comment on the PR's conversation."),
    body: body("A comment").describe("The comment, Markdown."),
  }),
  z.object({
    kind: z.literal("review").describe("A review, with any line comments: sent in one call."),
    event: ReviewEvent.describe(
      "comment (no verdict), approve, or requestChanges. The person may change it.",
    ),
    body: text("A review").describe("The review's body, Markdown; may be empty only to approve."),
    comments: z
      .array(lineComment)
      .max(COMMENTS_MAX)
      .default([])
      .describe(`Line comments on lines the PR's diff holds, at most ${COMMENTS_MAX}.`),
  }),
  z.object({
    kind: z.literal("reply").describe("A reply in a review thread of this PR."),
    threadId,
    body: body("A reply").describe("The reply, Markdown."),
  }),
  z.object({
    kind: z.literal("resolve").describe("Resolve (resolved: true) or unresolve a thread."),
    threadId,
    resolved: z.boolean(),
  }),
]);
type ProposedAction = z.infer<typeof ProposedAction>;

const actionsInput = z
  .array(ProposedAction)
  .min(1)
  .max(ACTIONS_MAX)
  .describe(
    `What to write, in the order it would be sent (1 to ${ACTIONS_MAX}; at most one review).`,
  );
const reasonInput = z
  .string()
  .trim()
  .min(1)
  .max(REASON_MAX)
  .describe("Why, for the person: plain text, your own words.");
const proposalId = z.string().min(1).describe("The proposal's id.");

const Out = z.object({ proposal: Proposal.describe("The proposal, as it is now.") });

/** Checks a text as the write verbs do, throwing VerbFailure. */
function bodyRule(what: string, value: string, mayBeEmpty = false) {
  const parsed = (mayBeEmpty ? text(what) : body(what)).safeParse(value);
  if (!parsed.success) throw new VerbFailure(`${what}: ${parsed.error.issues[0]!.message}`);
}

const threadRef = (t: ReviewThread): ThreadRef => {
  const last = t.comments.at(-1);
  return {
    path: t.path,
    line: t.line ?? t.originalLine,
    resolved: t.resolved,
    last: last
      ? {
          author: last.author?.login ?? null,
          body: last.body.length > LAST_MAX ? `${last.body.slice(0, LAST_MAX - 1)}…` : last.body,
        }
      : null,
  };
};

export function proposalVerbs(
  poller: Poller,
  sender: Sender,
  clock: Clock,
  gh: Runner,
  rt: ProposalRuntime,
) {
  const storeOf = (ctx: VerbContext) => createProposalStore(ctx.db);

  /** Reads now from GitHub, with its failure in words. */
  async function fresh<T>(repo: string, read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof GhError)) throw error;
      throw new VerbFailure(poller.failureWords(repo, error.failure));
    }
  }

  async function headOf(repo: string, number: number): Promise<PrDetail> {
    const { detail } = await fresh(repo, () => readDetail(gh, repo, number, clock.now()));
    if (!detail) throw new VerbFailure(`GitHub has no pull request ${repo}#${number}.`);
    return detail;
  }

  /** The actions checked against the PR as it is now, pinned to its head (spec 1.3, 1.4). */
  async function prepare(
    projectId: string,
    number: number,
    proposed: readonly ProposedAction[],
    commit: string | undefined,
  ) {
    const { repo } = sender.prOf(projectId, number);
    if (proposed.filter((a) => a.kind === "review").length > 1) {
      throw new VerbFailure("a proposal holds at most one review: put every line comment in it");
    }
    // Before anything parses a text, the preview included.
    for (const { where, body: text } of bodiesOf(proposed)) {
      const tangle = tangled(text);
      if (tangle) throw new VerbFailure(`${where} has ${tangle}: write it simpler`);
    }
    const size = bodiesOf(proposed).reduce((n, { body: text }) => n + text.length, 0);
    if (size > TEXTS_MAX) {
      throw new VerbFailure(`the texts are ${size} characters in all; at most ${TEXTS_MAX}`);
    }
    const detail = await headOf(repo, number);
    const head = detail.pr.headOid;
    if (commit && commit !== head) {
      throw new VerbFailure(
        `the PR is now at ${head.slice(0, 7)}, not ${commit.slice(0, 7)}: read it again ` +
          "(pulls_pullRequest, pulls_pullRequestFiles) and propose against the head",
      );
    }
    const wantsFiles = proposed.some((a) => a.kind === "review" && a.comments.length > 0);
    const files = wantsFiles
      ? await fresh(repo, () => readFiles(gh, repo, number, clock.now()))
      : null;
    // The files carry no commit: a push between the two reads would check them at another.
    if (files && (await headOf(repo, number)).pr.headOid !== head) {
      throw new VerbFailure("the PR moved while it was read; propose again");
    }
    const actions = proposed.map((a, i): Action => {
      const at = `action ${i + 1} (${a.kind})`;
      switch (a.kind) {
        case "comment":
          return { kind: "comment", body: a.body };
        case "review": {
          bodyRule(at, a.body, a.event === "approve");
          const comments = a.comments.map((c, k) => {
            const file = files?.files.find((f) => f.path === c.path);
            const where = `${at}, line comment ${k + 1}`;
            if (!file) throw new VerbFailure(`${where}: ${c.path} isn't in the PR's diff`);
            const start = c.startLine ?? c.line;
            const context = contextOf(file.patch, c.side, start, c.line);
            if (!context) {
              const lines = start === c.line ? `${c.line}` : `${start}-${c.line}`;
              throw new VerbFailure(
                `${where}: ${c.path}:${lines} isn't in the PR's diff on the ${c.side} side ` +
                  "(GitHub takes comments only on lines a hunk shows; pulls_pullRequestFiles " +
                  "has the patch)",
              );
            }
            return {
              path: c.path,
              line: c.line,
              startLine: start === c.line ? null : start,
              side: c.side,
              body: c.body,
              context,
            };
          });
          const review: Action = { kind: "review", event: a.event, body: a.body, comments };
          if (Buffer.byteLength(JSON.stringify(review)) > REVIEW_BYTES_MAX) {
            throw new VerbFailure(`${at}: the review is too long to send (at most 1 MB in all)`);
          }
          return review;
        }
        case "reply":
        case "resolve": {
          const thread = detail.threads.find((t) => t.id === a.threadId);
          if (!thread)
            throw new VerbFailure(`${at}: that review thread isn't on ${repo}#${number}`);
          if (a.kind === "reply") {
            return { kind: "reply", threadId: a.threadId, body: a.body, thread: threadRef(thread) };
          }
          if (thread.resolved === a.resolved) {
            throw new VerbFailure(
              `${at}: the thread is already ${a.resolved ? "resolved" : "open"}`,
            );
          }
          return {
            kind: "resolve",
            threadId: a.threadId,
            resolved: a.resolved,
            thread: threadRef(thread),
          };
        }
      }
    });
    return { repo, title: detail.pr.title, commit: head, actions };
  }

  /** What the agent should know of its texts: what the person's preview won't show as GitHub does. */
  const notesOf = (actions: readonly Action[]) =>
    bodiesOf(actions).flatMap(({ where, body }) =>
      textFlags(body).map((f) => `${where}: ${f.kind} ${f.detail}`),
    );

  const proposedOutput = z.object({
    proposal: Proposal.describe("The proposal, waiting for the person."),
    notes: z
      .array(z.string())
      .describe(
        "What the person's card flags in your texts (raw HTML, outside images, link targets, " +
          "mentions, hidden characters): GitHub shows or does these unlike the preview.",
      ),
  });

  const propose = defineVerb({
    name: "pulls.propose",
    risk: "write",
    scope: { project: "projectId" },
    description:
      "Proposes GitHub actions on a pull request for the person to approve: comments, one " +
      "review (comment, approve or requestChanges, with line comments on lines the diff holds), " +
      "replies in its review threads, threads resolved or unresolved. Nothing is sent: the " +
      "person sees each action as GitHub will show it, may edit texts, drop actions or line " +
      "comments and change the review's event, then approves (dev-hub sends it through their " +
      "gh, as them) or declines with a reason; you hear the outcome as a message. Pinned to the " +
      "PR's head now (pass the commit you read as `commit` to be sure it didn't move); line " +
      "comments are checked against its diff, threads against the PR. Put what belongs together " +
      `in one proposal. At most ${WAITING_MAX} wait per session; revise or withdraw yours with ` +
      "pulls.reviseProposal and pulls.withdrawProposal. Never merges.",
    input: z.object({
      ...target,
      actions: actionsInput,
      reason: reasonInput,
      commit: oid.optional().describe("The head commit you reviewed; refused when it moved."),
    }),
    output: proposedOutput,
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const store = storeOf(ctx);
      const proposedBy = ctx.caller === "agent" ? "agent" : "user";
      const session = ctx.session ?? null;
      if (store.waitingBy(proposedBy, session) >= WAITING_MAX) {
        throw new VerbFailure(
          `${WAITING_MAX} proposals wait for the person already; withdraw or revise one first`,
        );
      }
      const ready = await prepare(input.projectId, input.number, input.actions, input.commit);
      // Again now that the reads are done: proposals made at once count each other.
      if (store.waitingBy(proposedBy, session) >= WAITING_MAX) {
        throw new VerbFailure(
          `${WAITING_MAX} proposals wait for the person already; withdraw or revise one first`,
        );
      }
      const notes = notesOf(ready.actions);
      const at = iso(rt);
      const id = `pp_${randomUUID()}`;
      const base = {
        id,
        projectId: input.projectId,
        number: input.number,
        ...ready,
        reason: input.reason,
        revision: 1,
      };
      const proposal = store.insert({
        ...base,
        status: "waiting",
        hash: hashOf(base),
        proposedBy,
        proposerSession: session,
        proposerTitle: await sessionTitle(ctx),
        declineReason: null,
        sent: null,
        edited: false,
        head: null,
        results: null,
        createdAt: at,
        updatedAt: at,
        expiresAt: new Date(rt.now() + LIFETIME_MS).toISOString(),
        decidedAt: null,
      });
      emit(ctx, proposal);
      return { proposal, notes };
    },
  });

  const revise = defineVerb({
    name: "pulls.reviseProposal",
    risk: "write",
    scope: { project: "projectId" },
    description:
      "Replaces a waiting proposal's actions and/or reason. New actions are checked as " +
      "pulls.propose checks them and pinned to the PR's head now; a new reason alone keeps the " +
      "actions and their commit. Either bumps its revision, so the person looks again " +
      "(an approval of the old revision is refused). Only the session that proposed it may.",
    input: z.object({
      ...target,
      proposalId,
      actions: actionsInput.optional(),
      reason: reasonInput.optional(),
      commit: oid.optional().describe("The head commit you reviewed; refused when it moved."),
    }),
    output: proposedOutput,
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const store = storeOf(ctx);
      const p = proposalOn(store, input.projectId, input.number, input.proposalId);
      mustBeProposer(ctx, p);
      mustWait(p);
      if (!input.actions && !input.reason) {
        throw new VerbFailure("give new actions, a new reason, or both");
      }
      if (input.commit && !input.actions) {
        throw new VerbFailure("a commit goes with new actions: give the actions to pin anew");
      }
      const ready = input.actions
        ? await prepare(input.projectId, input.number, input.actions, input.commit)
        : { repo: p.repo, title: p.title, commit: p.commit, actions: p.actions };
      // The person approves for the repo they were shown: a remote changed since can't move it.
      if (ready.repo !== p.repo) {
        throw new VerbFailure(
          `the project's repo is ${ready.repo} now, and this was proposed on ${p.repo}: withdraw it`,
        );
      }
      const notes = notesOf(ready.actions);
      const reason = input.reason ?? p.reason;
      const hash = hashOf({ ...p, ...ready, reason, revision: p.revision + 1 });
      const next = store.revise(p.id, p.revision, { ...ready, reason, hash }, iso(rt));
      if (!next) throw new VerbFailure("the proposal changed meanwhile; read it again");
      emit(ctx, next);
      return { proposal: next, notes };
    },
  });

  const withdraw = defineVerb({
    name: "pulls.withdrawProposal",
    risk: "write",
    scope: { project: "projectId" },
    description:
      "Withdraws a waiting proposal; nothing is sent. Only the session that proposed it may.",
    input: z.object({ ...target, proposalId }),
    output: Out,
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const store = storeOf(ctx);
      const p = proposalOn(store, input.projectId, input.number, input.proposalId);
      mustBeProposer(ctx, p);
      mustWait(p);
      const done = store.close(p.id, "withdrawn", iso(rt));
      if (!done) throw new VerbFailure("the proposal is no longer waiting");
      return { proposal: emit(ctx, done) };
    },
  });

  const list = defineVerb({
    name: "pulls.proposals",
    risk: "read",
    scope: { project: "projectId" },
    description:
      "Proposed GitHub actions, newest first: one PR's (number), or the project's. Each with its " +
      "status (waiting, sending, approved with a result per action, declined with the person's " +
      "reason, withdrawn, expired), what was proposed and, once approved, what the person sent.",
    input: z.object({
      projectId: z
        .string()
        .min(1)
        .optional()
        .describe(
          "The project (projects.list); without it every project's (a session names its own).",
        ),
      number: target.number.optional().describe("Only this PR's proposals (needs projectId)."),
      status: z.enum(STATUSES).optional().describe("Only proposals in this status."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .describe(
          "At most this many decided ones, newest first (default 200); every open one comes.",
        ),
    }),
    output: z.object({ proposals: z.array(Proposal).describe("Newest first.") }),
    // Reads only: a proposal whose time is up reads expired; the sweep stores it.
    run: async (input, ctx) => {
      if (input.number !== undefined && !input.projectId) {
        throw new VerbFailure("a PR's number needs its projectId");
      }
      let decided = input.limit ?? 200;
      const proposals = storeOf(ctx)
        .list(input.projectId, input.number)
        .map((p) => asOfNow(rt, p))
        .filter((p) => !input.status || p.status === input.status)
        .filter((p) => p.status === "waiting" || p.status === "sending" || decided-- > 0);
      return { proposals };
    },
  });

  const toWrite = (a: SentAction, commit: string): Write => {
    switch (a.kind) {
      case "comment":
        return { kind: "comment", body: a.body };
      case "reply":
        return { kind: "reply", threadId: a.threadId, body: a.body };
      case "resolve":
        return { kind: "resolve", threadId: a.threadId, resolved: a.resolved };
      case "review":
        return {
          kind: "review",
          event: a.event,
          body: a.body,
          commit,
          comments: a.comments.map(({ path, line, startLine, side, body }) => ({
            path,
            line,
            startLine,
            side,
            body,
          })),
        };
    }
  };

  const approve = defineVerb({
    name: "pulls.approveProposal",
    risk: "approve",
    scope: { project: "projectId" },
    description:
      "The person approves a waiting proposal at the revision, hash and PR head they were " +
      "shown, with their edits (texts, a review's event, actions and line comments dropped; " +
      "nothing added or moved). dev-hub sends each action through the person's gh, as them, in " +
      "order, and stops at the first that fails or isn't answered, with no retry. The proposer " +
      "hears the result. Agents can't call it.",
    input: z.object({
      ...target,
      proposalId,
      revision: z.number().int().min(1).describe("The revision the person saw."),
      hash: z.string().min(1).describe("The proposal's hash the person saw."),
      head: oid.describe("The PR's head commit the card showed."),
      actions: z
        .array(Approved)
        .max(ACTIONS_MAX)
        .describe("The actions as approved, each by its index (`of`), in order."),
    }),
    output: Out,
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const store = storeOf(ctx);
      const p = proposalOn(store, input.projectId, input.number, input.proposalId);
      mustWait(p);
      if (input.revision !== p.revision) {
        throw new VerbFailure(
          `the proposal was revised (revision ${p.revision}, you saw ${input.revision}): ` +
            "look at the new revision and approve that",
        );
      }
      if (input.hash !== p.hash) {
        throw new VerbFailure("the proposal changed since it was shown: look at it again");
      }
      const { sent, edited } = applyEdits(p.actions, input.actions, bodyRule);
      const review = sent.find((a) => a.kind === "review");
      if (review && Buffer.byteLength(JSON.stringify(review)) > REVIEW_BYTES_MAX) {
        throw new VerbFailure("the review is too long to send (at most 1 MB in all)");
      }
      // The project must still push to the repo the proposal is on: a remote changed since
      // would send it to another repo's PR of the same number.
      const now = sender.prOf(p.projectId, p.number).repo;
      if (now !== p.repo) {
        throw new VerbFailure(
          `the project now reads ${now}, not ${p.repo}, where this was proposed: nothing was sent`,
        );
      }
      const head = (await headOf(p.repo, p.number)).pr.headOid;
      if (head !== input.head) {
        // The card reads the PR again after this: not from a copy older than the head here.
        poller.prDetails.delete(`${p.repo}#${p.number}`);
        poller.prFiles.delete(`${p.repo}#${p.number}`);
        throw new VerbFailure(
          `the PR has new commits since the card showed it (now ${head.slice(0, 7)}): nothing ` +
            "was sent; look again",
        );
      }
      const started = store.startSending(
        p.id,
        { revision: p.revision, hash: p.hash },
        sent,
        edited,
        head,
        iso(rt),
      );
      if (!started) throw new VerbFailure("the proposal changed meanwhile: look at it again");
      emit(ctx, started);
      let done: Proposal | null = null;
      rt.sending.add(p.id);
      try {
        for (const a of sent) {
          // Until its result lands it reads unknown, so a stop meanwhile sends it never again.
          const going = store.result(p.id, {
            of: a.of,
            status: "unknown",
            url: null,
            error: "dev-hub stopped while sending it",
          });
          if (!going) break;
          let out: Awaited<ReturnType<Sender["write"]>>;
          try {
            out = await sender.write(p.projectId, p.number, toWrite(a, p.commit), p.repo);
          } catch (error) {
            // gh may have run: what happened isn't known.
            out = {
              status: "unknown",
              error: error instanceof Error ? error.message : String(error),
            };
          }
          const kept = store.result(p.id, {
            of: a.of,
            status: out.status,
            url: out.status === "sent" ? out.value.url : null,
            error: out.status === "sent" ? null : out.error,
          });
          if (!kept || out.status !== "sent") break;
        }
      } finally {
        rt.sending.delete(p.id);
        done = store.finish(p.id, iso(rt));
      }
      if (!done) throw new VerbFailure("the proposal changed while it was sent");
      emit(ctx, done);
      const results = done.results ?? [];
      const count = results.filter((r) => r.status === "sent").length;
      const bad = results.find((r) => r.status === "failed" || r.status === "unknown");
      const changes = changesOf(p.actions, sent);
      await tell(
        rt,
        ctx,
        done,
        `[pulls] The person approved your proposal ${done.id} for #${done.number} (revision ` +
          `${done.revision}): ${count} of ${sent.length} sent` +
          (bad
            ? `; action ${bad.of + 1} ${bad.status === "unknown" ? "may not have gone" : "failed"}: ` +
              `${bad.error}. The rest weren't sent; nothing is retried.`
            : ".") +
          (changes.length ? ` They changed it first: ${changes.join("; ")}.` : ""),
        { wake: true },
      );
      return { proposal: done };
    },
  });

  const decline = defineVerb({
    name: "pulls.declineProposal",
    risk: "write",
    // The person's answer to an agent's proposal, as settings.decline is.
    agents: false,
    scope: { project: "projectId" },
    description:
      "The person declines a waiting proposal, with an optional reason; nothing is sent. The " +
      "reason goes as a message to the session that proposed it. Agents can't call it.",
    input: z.object({
      ...target,
      proposalId,
      reason: z.string().max(REASON_MAX).optional().describe("Why, for the proposer."),
    }),
    output: Out,
    run: async (input, ctx) => {
      expireDue(rt, ctx);
      const store = storeOf(ctx);
      const p = proposalOn(store, input.projectId, input.number, input.proposalId);
      mustWait(p);
      const why = input.reason?.trim() ? input.reason.trim() : undefined;
      const done = store.close(p.id, "declined", iso(rt), why);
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
        `[pulls] The person declined your proposal ${done.id} for #${done.number}. Nothing ` +
          `was sent${quoted}`,
        { wake: true },
      );
      return { proposal: done };
    },
  });

  return [propose, revise, withdraw, list, approve, decline];
}
