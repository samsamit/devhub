// What the settings feature's verbs take and give (docs/specs/setting-proposals.md).
// Shared by the server and the UI, so it imports zod only.

import { z } from "zod";

/** How many calls one proposal holds. */
export const MAX_CALLS = 5;
/** Waiting proposals one proposing session may have at once. */
export const MAX_WAITING = 5;
/** How long a proposal waits before it expires. */
export const EXPIRES_MS = 7 * 24 * 60 * 60 * 1000;
/** The longest reason. */
export const MAX_REASON = 2000;

export const Status = z.enum([
  "waiting",
  "approved",
  "declined",
  "withdrawn",
  "expired",
  "superseded",
  "obsolete",
]);
export type Status = z.infer<typeof Status>;

export const Call = z.object({
  verb: z.string().min(1).describe("A proposable verb's name (settings.proposable lists them)."),
  input: z
    .record(z.string(), z.unknown())
    .describe("Its exact input, as the verb's own schema takes it."),
});
export type Call = z.infer<typeof Call>;

export const Field = z.object({
  label: z.string().describe("What the field is, for people."),
  current: z.string().nullable().describe("Its value now, as text; null when unset."),
  proposed: z.string().nullable().describe("The value the call would set; null to clear it."),
  kind: z
    .enum(["text", "command", "path"])
    .describe("command: runs on the person's machine, shown verbatim; path: shown verbatim."),
  widens: z.boolean().describe("The proposed value widens what agents may do."),
  pin: z.string().optional().describe("A command's file fingerprint, part of the hash."),
  note: z.string().optional().describe("A line for the person under the value."),
  private: z
    .boolean()
    .optional()
    .describe("Its current value is the person's to see: agents get it as HIDDEN."),
});
export type Field = z.infer<typeof Field>;

/** What an agent reads in place of a private field's current value. */
export const HIDDEN = "(hidden from agents)";

export const Shown = z.object({
  verb: z.string().describe("The call's verb."),
  title: z.string().describe("What the call is about, for people."),
  fields: z.array(Field).describe("Each field the call sets, current and proposed."),
});
export type Shown = z.infer<typeof Shown>;

export const Result = z.object({
  verb: z.string().describe("The call's verb."),
  status: z
    .enum(["applied", "failed", "skipped"])
    .describe("applied; failed (with error); skipped: not run after an earlier failure."),
  error: z.string().optional().describe("Why it failed."),
});
export type Result = z.infer<typeof Result>;

export const Proposal = z.object({
  id: z.string().describe("The proposal's id."),
  projectId: z.string().describe("The project it belongs to."),
  calls: z.array(Call).describe("The calls, in the order an approval makes them."),
  reason: z.string().describe("The proposing agent's reason, in its own words."),
  status: Status.describe(
    "waiting, approved, declined, withdrawn, expired, superseded, or obsolete (every value " +
      "was already as proposed when the person approved).",
  ),
  revision: z.number().int().describe("Bumped by every revision; an approval names it."),
  hash: z.string().describe("What the person is shown, pinned: an approval names it."),
  shown: z.array(Shown).describe("Per call, what it changes: the card's diff."),
  proposedBy: z.enum(["agent", "user"]).describe("Who proposed it."),
  proposerSession: z.string().nullable().describe("The dev-hub session that proposed it."),
  proposerTitle: z.string().nullable().describe("That session's title when it proposed."),
  stale: z
    .string()
    .nullable()
    .describe(
      "Why it can't be approved as it stands (a command's file changed since it was " +
        "proposed): its agent revises it. Null while it can be approved.",
    ),
  declineReason: z.string().nullable().describe("The person's reason, when declined."),
  supersededBy: z.string().nullable().describe("The newer proposal that replaced it."),
  results: z.array(Result).nullable().describe("Per call, what an approval did."),
  createdAt: z.string().describe("When it was proposed (ISO 8601)."),
  updatedAt: z.string().describe("When it last changed (ISO 8601)."),
  expiresAt: z.string().describe("When a waiting proposal expires (ISO 8601)."),
  decidedAt: z.string().nullable().describe("When it left waiting (ISO 8601)."),
});
export type Proposal = z.infer<typeof Proposal>;

export type ProposalEvent = { type: "settings.proposalUpserted"; proposal: Proposal };

/** The verbs whose calls in a chat show the proposal card. */
export const CARD_VERBS = ["settings.propose", "settings.reviseProposal"] as const;
