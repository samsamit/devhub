// The demo's long planning room (T-39): five members (the lead, investigator,
// edge-cases, planner, critic) on one ticket, with long Markdown messages,
// tables and plans, a verdict back and forth, a delivery the person's looser
// mode refused, and a pause. Each entry is posted by its sender's own tool.
// It follows the lead rule (T-81, docs/specs/room-one-chat.md): members report
// to the lead, and write to the person only to answer the person's message.

export const PLANNING_ROOM = {
  title: "Approval delegation planning",
  goal:
    "PLANNING ONLY: plan approval delegation for invoices (an approver hands their " +
    "approvals to a deputy for a period).\n\n" +
    "investigate → cases → plan → review.\n\n" +
    "investigator: map how approvals work today. edge-cases: list the failure modes, " +
    "permissions first. planner: write the plan from both. critic: review the plan until " +
    "it is ready.",
  members: [
    { name: "investigator", role: "dev-hub:code-investigator" },
    { name: "edge-cases", role: "dev-hub:edge-case-analyst" },
    { name: "planner", role: "dev-hub:feature-planner" },
    { name: "critic", role: "dev-hub:plan-critic" },
  ],
};

/** The roles the room's members run as, for the demo's library. */
export const PLANNING_ROLES: [name: string, description: string][] = [
  ["code-investigator", "Maps how the code does something today, with file:line evidence."],
  ["edge-case-analyst", "Finds the edge cases and failure modes of a proposed change."],
  ["feature-planner", "Writes a feature plan from the team's findings."],
  ["plan-critic", "Reviews a plan before it is built and returns prioritised findings."],
];

export type RoomPost = {
  from: string;
  to: string;
  text: string;
  /** The entry (its index in this list, as seq − 1) it answers, when the sender named it. */
  replyTo?: number;
  /** The person's post carries a mock-up image and a notes file (T-123). */
  attach?: true;
};

const findings = `## Findings: how approvals work today

Approvals live in \`src/approvals/\`; an invoice is approved by whoever holds the
\`invoice.approve\` permission on its cost centre.

| Piece | Where | What it does |
| --- | --- | --- |
| \`ApprovalPolicy\` | src/approvals/policy.ts:18 | Picks the approvers of a cost centre, in order |
| \`approveInvoice\` | src/approvals/approve.ts:42 | Checks \`invoice.approve\`, writes the step, emits \`invoice.approved\` |
| \`approval_steps\` | migrations/0031_approval_steps.sql | One row per step: invoice, approver, decided_at |
| \`ApproverInbox\` | web/inbox/ApproverInbox.tsx:77 | Lists invoices waiting for the signed-in user |
| Reminder job | src/jobs/remind-approvers.ts:12 | Mails approvers with invoices older than 3 days |

### What matters for delegation

1. The permission check (approve.ts:51) reads the **signed-in user** only; there is no
   notion of acting for someone else.
2. \`approval_steps.approver_id\` is the person who decided. An audit trail of "who
   acted for whom" would need a second column.
3. The inbox query (inbox.ts:30) joins on the cost centre's approvers; a deputy would
   not see anything without a change there.
4. The reminder job mails the approver only.

\`\`\`ts
// src/approvals/approve.ts:51
if (!user.can("invoice.approve", invoice.costCentreId)) {
  throw new Forbidden("not an approver of this cost centre");
}
\`\`\`

No existing feature flags touch approvals.`;

const cases = `## Edge cases: approval delegation

Permissions first, then time, then data.

| # | Case | What should happen | Why |
| --- | --- | --- | --- |
| 1 | Deputy lacks access to the cost centre's invoices | The deputy sees them only while the delegation runs | Visibility is the delegation's whole point |
| 2 | Deputy is also the invoice's submitter | Refused: no one approves their own invoice | Separation of duties holds through delegation |
| 3 | Delegation to someone who delegated back | Refused at creation: no cycles | A cycle makes nobody responsible |
| 4 | Approver's account is removed mid-delegation | The delegation ends; waiting invoices return to the policy's next approver | A deputy of no one acts for nobody |
| 5 | Delegation period ends while the deputy has an invoice open | The approve call is refused with "delegation ended" | Checked at decision time, not at open time |
| 6 | Two deputies for overlapping periods | Refused: one deputy at a time | Keeps the audit trail readable |
| 7 | Time zones: a period that ends "Friday" | Periods are dates in the approver's time zone, inclusive | What a person means by "until Friday" |
| 8 | Reminder mails during a delegation | Go to the deputy, cc the approver | The approver still owns the result |

**Blocker for the plan:** case 2 needs the submitter on every invoice; 4% of old invoices
have none (imported before 2023). The plan must say what those do.`;

const plan1 = `# Plan: approval delegation (draft 1)

## Problem

Approvers away for a week hold up every invoice on their cost centres. They share
passwords today (seen in two support tickets).

## Decisions

1. **A delegation** is \`(approver, deputy, from, to)\`, dates inclusive in the
   approver's time zone (case 7). One active delegation per approver (case 6).
2. **The check** at approve.ts:51 becomes \`canApprove(user, invoice)\`: the user is an
   approver, or the deputy of one with a running delegation.
3. **Audit:** \`approval_steps\` gains \`on_behalf_of\` (nullable).
4. **Inbox:** the query also lists invoices of approvers the user deputises for.

## Data model

\`\`\`sql
CREATE TABLE approval_delegations (
  id uuid PRIMARY KEY,
  approver_id uuid NOT NULL REFERENCES users(id),
  deputy_id uuid NOT NULL REFERENCES users(id),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  CHECK (approver_id <> deputy_id)
);
ALTER TABLE approval_steps ADD COLUMN on_behalf_of uuid REFERENCES users(id);
\`\`\`

## API

| Method | Path | Who |
| --- | --- | --- |
| POST | /delegations | the approver, for themselves |
| DELETE | /delegations/:id | the approver |
| GET | /delegations | the approver and the deputy |

## Test plan

- Unit: \`canApprove\` for each of cases 1–6.
- Integration: approve as deputy writes \`on_behalf_of\`; ending a delegation refuses.

## Open questions

- Who may create a delegation for someone else (an admin on sick leave)?`;

const verdict1 = `## Verdict: not ready

Three findings, in order:

1. **Blocker: self-approval through delegation (case 2) isn't in the plan.** Decision 2
   lets a deputy who submitted the invoice approve it. Add the submitter check to
   \`canApprove\`, and say what the 4% without a submitter do (edge-cases' blocker).
2. **Cycles (case 3) aren't refused anywhere.** POST /delegations must refuse a deputy
   who has a running delegation back to the approver.
3. **Account removal (case 4)** has no owner: the plan doesn't end delegations when a
   user is removed.

Smaller: the test plan should name case 5 (decided at approve time), and the inbox change
needs an index on \`(deputy_id, starts_on, ends_on)\`.`;

const plan2 = `# Plan: approval delegation (draft 2)

Changes from draft 1, answering the critic's three findings:

1. \`canApprove\` refuses when \`invoice.submitter_id = user.id\`. Invoices **without a
   submitter** (imported before 2023) can't be approved by a deputy at all; the
   approver still can. A banner in the inbox says so.
2. POST /delegations refuses a deputy whose own running delegation names the approver
   ("that would make a cycle").
3. Removing a user ends every delegation naming them, in the same transaction
   (\`users.remove\` hook); their waiting invoices go back to the policy.

Also: case 5 has its own test; the index is in the migration.

\`\`\`sql
CREATE INDEX approval_delegations_deputy
  ON approval_delegations (deputy_id, starts_on, ends_on);
\`\`\`

Everything else as in draft 1.`;

const verdict2 = `## Verdict: ready

All three findings are answered and the smaller ones too. One note for the builder, not
a blocker: log the refusal reasons, support will ask.`;

const report = `## Plan ready for your OK

The plan for approval delegation is reviewed and **ready** (critic, two rounds).

- A delegation: approver, deputy, from–to dates; one at a time; no cycles.
- Deputies approve on the approver's behalf; the audit trail names both.
- Never their own invoices; old invoices without a submitter stay with the approver.
- Removing a user ends their delegations.

The full plan is the planner's draft 2 above.`;

/** The log, in order. The person's own posts go through rooms.post as the person. */
export const PLANNING_LOG: RoomPost[] = [
  {
    from: "user",
    to: "all",
    text: "Plan approval delegation for invoices; the goal has the order. Ask me if anything is unclear.",
    attach: true,
  },
  {
    from: "lead",
    to: "investigator",
    text: "Start: map how an invoice is approved today, file:line for each piece.",
    replyTo: 0,
  },
  { from: "investigator", to: "lead", text: findings, replyTo: 1 },
  {
    from: "lead",
    to: "edge-cases",
    text: "Investigator's findings are in #3. List the edge cases, permissions first.",
  },
  { from: "edge-cases", to: "lead", text: cases, replyTo: 3 },
  {
    from: "lead",
    to: "planner",
    text: "Write the plan from #3 and #5, then send it to critic.",
  },
  { from: "planner", to: "critic", text: plan1 },
  // No replyTo: the view pairs it with the planner's draft by who answered whom.
  { from: "critic", to: "planner", text: verdict1 },
  { from: "planner", to: "critic", text: plan2, replyTo: 7 },
  { from: "critic", to: "planner", text: verdict2, replyTo: 8 },
  {
    from: "user",
    to: "critic",
    text: "Is the self-approval risk closed now, or only narrowed?",
  },
  {
    from: "critic",
    to: "user",
    text: "Closed: `canApprove` refuses when the submitter is the deputy, and invoices without a submitter go to the approver only (plan, step 1).",
    replyTo: 10,
  },
  { from: "planner", to: "lead", text: report },
  {
    from: "lead",
    to: "user",
    text: "Plan's ready (#13), with critic's ready verdict. One decision is yours; I've asked it.",
  },
];
