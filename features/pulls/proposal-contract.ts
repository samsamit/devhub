// Proposed GitHub actions on a PR (docs/specs/pr-proposals.md, ADR 0019): what a proposal holds,
// as the verbs give it and the card shows it. Browser-safe.

import { z } from "zod";

/** One line of a diff as a line comment keeps it: its kind, numbers, text, and whether it is commented. */
export const DiffLine = z.object({
  kind: z.enum(["add", "del", "ctx"]).describe("Added, removed, or unchanged."),
  old: z.number().nullable().describe("Its number in the old file; null when added."),
  new: z.number().nullable().describe("Its number in the new file; null when removed."),
  text: z.string(),
  marked: z.boolean().describe("One of the lines the comment is on."),
});
export type DiffLine = z.infer<typeof DiffLine>;

export const Side = z.enum(["right", "left"]);

export const StoredComment = z.object({
  path: z.string(),
  line: z.number(),
  startLine: z.number().nullable(),
  side: Side,
  body: z.string(),
  context: z.array(DiffLine).describe("The diff around it at the proposal's commit."),
});
export type StoredComment = z.infer<typeof StoredComment>;

/** A review thread as it was when proposed, for the card. */
export const ThreadRef = z.object({
  path: z.string(),
  line: z.number().nullable(),
  resolved: z.boolean(),
  last: z
    .object({ author: z.string().nullable(), body: z.string() })
    .nullable()
    .describe("Its last comment (cut to 600 characters)."),
});
export type ThreadRef = z.infer<typeof ThreadRef>;

export const ReviewEvent = z.enum(["comment", "approve", "requestChanges"]);
export type ReviewEvent = z.infer<typeof ReviewEvent>;

export const Action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("comment"), body: z.string() }),
  z.object({
    kind: z.literal("review"),
    event: ReviewEvent,
    body: z.string(),
    comments: z.array(StoredComment),
  }),
  z.object({ kind: z.literal("reply"), threadId: z.string(), body: z.string(), thread: ThreadRef }),
  z.object({
    kind: z.literal("resolve"),
    threadId: z.string(),
    resolved: z.boolean(),
    thread: ThreadRef,
  }),
]);
export type Action = z.infer<typeof Action>;

/** An action as the person approved it: `of` the proposed one, its line comments `of` theirs. */
export const SentAction = z.discriminatedUnion("kind", [
  z.object({ of: z.number(), kind: z.literal("comment"), body: z.string() }),
  z.object({
    of: z.number(),
    kind: z.literal("review"),
    event: ReviewEvent,
    body: z.string(),
    comments: z.array(StoredComment.extend({ of: z.number() })),
  }),
  z.object({ of: z.number(), kind: z.literal("reply"), threadId: z.string(), body: z.string() }),
  z.object({
    of: z.number(),
    kind: z.literal("resolve"),
    threadId: z.string(),
    resolved: z.boolean(),
  }),
]);
export type SentAction = z.infer<typeof SentAction>;

export const Result = z.object({
  of: z.number().describe("The proposed action's index."),
  status: z
    .enum(["sent", "failed", "unknown", "skipped"])
    .describe(
      "sent; failed (refused, nothing happened); unknown (GitHub didn't answer: it may or may " +
        "not have happened); skipped (an earlier one didn't go).",
    ),
  url: z.string().nullable().describe("What was written, on GitHub."),
  error: z.string().nullable(),
});
export type Result = z.infer<typeof Result>;

export const STATUSES = [
  "waiting",
  "sending",
  "approved",
  "declined",
  "withdrawn",
  "expired",
] as const;
export type ProposalStatus = (typeof STATUSES)[number];

export const Proposal = z.object({
  id: z.string(),
  projectId: z.string(),
  repo: z.string(),
  number: z.number(),
  title: z.string().describe("The PR's title when proposed."),
  commit: z.string().describe("The PR's head when proposed: line comments are on it."),
  actions: z.array(Action),
  reason: z.string().describe("The proposer's reason, its own words."),
  status: z.enum(STATUSES),
  revision: z.number(),
  hash: z.string().describe("What an approval pins (with the revision)."),
  proposedBy: z.enum(["agent", "user"]),
  proposerSession: z.string().nullable(),
  proposerTitle: z.string().nullable(),
  declineReason: z.string().nullable(),
  sent: z.array(SentAction).nullable().describe("What the person approved, in order."),
  edited: z.boolean().describe("The person changed what was proposed before sending."),
  head: z.string().nullable().describe("The PR's head when the person approved."),
  results: z.array(Result).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  expiresAt: z.string(),
  decidedAt: z.string().nullable(),
});
export type Proposal = z.infer<typeof Proposal>;

export type ProposalEvent = { type: "pulls.proposalUpserted"; proposal: Proposal };

/** The person's approval of one action: its index and what may change (spec 1.6). */
export const Approved = z.discriminatedUnion("kind", [
  z.object({ of: z.number().int().min(0), kind: z.literal("comment"), body: z.string() }).strict(),
  z
    .object({
      of: z.number().int().min(0),
      kind: z.literal("review"),
      event: ReviewEvent,
      body: z.string(),
      comments: z.array(z.object({ of: z.number().int().min(0), body: z.string() }).strict()),
    })
    .strict(),
  z.object({ of: z.number().int().min(0), kind: z.literal("reply"), body: z.string() }).strict(),
  z.object({ of: z.number().int().min(0), kind: z.literal("resolve") }).strict(),
]);
export type Approved = z.infer<typeof Approved>;

/** The verbs a PR session gets bound to its PR (pr-proposals.md 1.11). */
export const PROPOSING_VERBS = [
  "pulls.propose",
  "pulls.reviseProposal",
  "pulls.withdrawProposal",
  "pulls.proposals",
] as const;
