// The ticket fields pulls provides (docs/specs/provided-fields.md 4): added to
// every project's tickets through core while pulls runs (ADR 0004), written
// with tickets.provide from pulls' own context. pulls never imports tickets:
// the records below are data in the shape tickets' structure takes.

import type { Contribution, LayoutItem } from "@dev-hub/core";
import { mostUrgent, statusOf, type Attention, type PrView } from "./match.ts";

export const PR_FIELD = "pulls.pr";
export const STATE_FIELD = "pulls.state";
export const CHECKS_FIELD = "pulls.checks";
export const REVIEW_FIELD = "pulls.review";
/** Checks and review in one word, as the chip's colour (T-69). */
export const STATUS_FIELD = "pulls.status";
/** Who must act on the ticket's PRs (pr-attention.md 2). */
export const ATTENTION_FIELD = "pulls.attention";

/** The attention field's words, per value. */
export const ATTENTION_WORDS: Record<Attention, string> = {
  reviewRequested: "review requested",
  changesRequested: "changes requested",
  checksFailing: "checks failing",
  readyToMerge: "ready to merge",
  none: "none",
};

/** The fields, as records of tickets' structure (`name`, `label`, `type`, `options`). */
export const PULLS_FIELDS = [
  { name: PR_FIELD, label: "PR", type: "link", options: "" },
  { name: STATE_FIELD, label: "PR state", type: "choice", options: "open, draft, merged, closed" },
  {
    name: CHECKS_FIELD,
    label: "Checks",
    type: "choice",
    options: "passing, failing, pending, none",
  },
  {
    name: REVIEW_FIELD,
    label: "Review",
    type: "choice",
    options: "approved, changes requested, waiting, none",
  },
  { name: STATUS_FIELD, label: "PR status", type: "choice", options: "failing, waiting, ok" },
  {
    name: ATTENTION_FIELD,
    label: "PR needs you",
    type: "choice",
    options: Object.values(ATTENTION_WORDS).join(", "),
  },
] as const;

/** The part pulls adds to tickets' card and row and draws itself (T-24): the PR chip. */
export const PR_PART = "pulls.pr";
/** tickets' type for a part another feature draws: its layouts allow a chip. */
const PR_CHIP = { name: PR_PART, label: "Pull request", type: "drawn" };

/** Each attention value's badge tone on the card (pr-attention.md 2). */
const ATTENTION_TONES = {
  reviewRequested: "waiting",
  changesRequested: "danger",
  checksFailing: "danger",
  readyToMerge: "success",
} as const;

/**
 * What a card shows by default while pulls runs, at its layout's end: who must act, as a badge
 * in its tone (only one value holds), then the chip while there is a PR.
 */
const CARD_ITEMS: LayoutItem[] = [
  ...Object.entries(ATTENTION_TONES).map(([value, tone]): LayoutItem => ({
    part: `field.${ATTENTION_FIELD}`,
    element: "badge",
    tone,
    weight: "medium",
    priority: "high",
    when: [{ on: `field.${ATTENTION_FIELD}`, is: ATTENTION_WORDS[value as Attention] }],
  })),
  { part: PR_PART, element: "chip", when: [{ on: `field.${PR_FIELD}`, empty: false }] },
];

export const contributions: Contribution[] = [
  { feature: "tickets", customisation: "structure", records: { fields: [...PULLS_FIELDS] } },
  // The sidebar row follows the card until a project sets its own.
  { feature: "tickets", customisation: "card", parts: [PR_CHIP], defaults: { rows: CARD_ITEMS } },
  { feature: "tickets", customisation: "row", parts: [PR_CHIP] },
];

const CHECKS = { passing: "passing", failing: "failing", running: "pending", none: "none" };
const REVIEW = {
  approved: "approved",
  changesRequested: "changes requested",
  reviewRequested: "waiting",
  none: "none",
};

/**
 * A ticket's values from its PRs in shown order: the first PR's link, state, checks, review
 * and status, and the most urgent attention of them all; every field cleared (null) without one.
 */
export function valuesOf(prs: readonly PrView[]): Record<string, string | null> {
  const pr = prs[0];
  return {
    [PR_FIELD]: pr?.url ?? null,
    [STATE_FIELD]: pr?.state ?? null,
    [CHECKS_FIELD]: pr?.checks ? CHECKS[pr.checks.state] : null,
    [REVIEW_FIELD]: pr?.review ? REVIEW[pr.review] : null,
    [STATUS_FIELD]: pr ? statusOf(pr) : null,
    [ATTENTION_FIELD]: pr ? ATTENTION_WORDS[mostUrgent(prs.map((p) => p.attention))] : null,
  };
}

/** What of `values` differs from what a ticket holds now; empty when nothing does. */
export function changes(
  values: Record<string, string | null>,
  held: Readonly<Record<string, string>>,
): Record<string, string | null> {
  return Object.fromEntries(
    Object.entries(values).filter(([k, v]) => (Object.hasOwn(held, k) ? held[k]! : null) !== v),
  );
}
