// The person's edits on a proposal's card (pr-proposals.md 1.6, 4): per action whether it
// goes, its text and a review's event, per line comment whether it goes and its text; and
// the approval they make.

import { observable } from "@dev-hub/core/client";
import type { Approved, Proposal, ReviewEvent } from "../proposal-contract.ts";

export type DraftComment = { keep: boolean; body: string };
export type DraftAction = {
  keep: boolean;
  /** The text a comment, reply or review sends; "" for a resolve. */
  body: string;
  event: ReviewEvent | null;
  comments: DraftComment[];
};
/** A draft is of one revision: a revision of the proposal starts it again. */
export type Draft = { revision: number; actions: DraftAction[] };

export function draftOf(p: Proposal): Draft {
  return {
    revision: p.revision,
    actions: p.actions.map((a) => ({
      keep: true,
      body: a.kind === "resolve" ? "" : a.body,
      event: a.kind === "review" ? a.event : null,
      comments: a.kind === "review" ? a.comments.map((c) => ({ keep: true, body: c.body })) : [],
    })),
  };
}

/** A decided proposal as it went: what the person approved, the rest left out. */
export function sentDraft(p: Proposal): Draft {
  const as = draftOf(p);
  return {
    ...as,
    actions: as.actions.map((d, of) => {
      const sent = p.sent?.find((s) => s.of === of);
      if (!sent) return { ...d, keep: false };
      if (sent.kind === "resolve") return d;
      if (sent.kind !== "review") return { ...d, body: sent.body };
      return {
        ...d,
        body: sent.body,
        event: sent.event,
        comments: d.comments.map((c, k) => {
          const went = sent.comments.find((x) => x.of === k);
          return went ? { keep: true, body: went.body } : { ...c, keep: false };
        }),
      };
    }),
  };
}

/** What the person has of a waiting proposal: the revision they looked at, and their edits. */
export type Desk = { seen: number; draft: Draft | null; reason: string };

/**
 * Desks by proposal, kept while dev-hub is open and shared by every copy of the card (the
 * chat, Needs you, the PR page): an edit in one is the edit in all, and a card unmounts with
 * a sub-tab or a step in the deck.
 */
export const desks = observable<ReadonlyMap<string, Desk>>(new Map());

export function changeDesk(p: Proposal, change: Partial<Desk>): void {
  const now = desks.get().get(p.id) ?? { seen: p.revision, draft: null, reason: "" };
  desks.set(new Map(desks.get()).set(p.id, { ...now, ...change }));
}

/** Decided: nothing of it is kept. */
export function clearDesk(id: string): void {
  const next = new Map(desks.get());
  next.delete(id);
  desks.set(next);
}

/** The approval the draft makes: the kept actions and line comments, by index. */
export function approvedOf(p: Proposal, d: Draft): Approved[] {
  return p.actions.flatMap((a, of): Approved[] => {
    const e = d.actions[of];
    if (!e?.keep) return [];
    switch (a.kind) {
      case "comment":
      case "reply":
        return [{ of, kind: a.kind, body: e.body }];
      case "resolve":
        return [{ of, kind: "resolve" }];
      case "review":
        return [
          {
            of,
            kind: "review",
            event: e.event ?? a.event,
            body: e.body,
            comments: e.comments.flatMap((c, k) => (c.keep ? [{ of: k, body: c.body }] : [])),
          },
        ];
    }
  });
}

/** Why the draft can't be sent as it stands, in words; null when it can. */
export function draftProblem(p: Proposal, d: Draft): string | null {
  const approved = approvedOf(p, d);
  if (approved.length === 0) return "Keep at least one action, or decline.";
  for (const a of approved) {
    const where = `Action ${a.of + 1}`;
    if (a.kind === "comment" || a.kind === "reply") {
      if (!a.body.trim()) return `${where} has no text.`;
    } else if (a.kind === "review") {
      if (a.event !== "approve" && !a.body.trim()) {
        return `${where}: a review needs a body, but to approve.`;
      }
      const empty = a.comments.find((c) => !c.body.trim());
      if (empty) return `${where}: line comment ${empty.of + 1} has no text.`;
    }
  }
  return null;
}

export const setAction = (d: Draft, of: number, change: Partial<DraftAction>): Draft => ({
  ...d,
  actions: d.actions.map((a, i) => (i === of ? { ...a, ...change } : a)),
});

export const setComment = (
  d: Draft,
  of: number,
  k: number,
  change: Partial<DraftComment>,
): Draft => ({
  ...d,
  actions: d.actions.map((a, i) =>
    i === of
      ? { ...a, comments: a.comments.map((c, j) => (j === k ? { ...c, ...change } : c)) }
      : a,
  ),
});

const VERDICT: Record<ReviewEvent, string> = {
  comment: "a review",
  approve: "a review that approves the PR",
  requestChanges: "a review that requests changes",
};

/** What the approval sends, in words: "a review that approves the PR (1 of 2 line comments), 1 reply". */
export function sendsWords(p: Proposal, approved: readonly Approved[]): string {
  const words: string[] = [];
  for (const a of approved) {
    if (a.kind !== "review") continue;
    const proposed = p.actions[a.of];
    const all = proposed?.kind === "review" ? proposed.comments.length : 0;
    const kept = a.comments.length;
    const comments = `${kept === all ? "" : `${kept} of `}${all} line comment${all === 1 ? "" : "s"}`;
    words.push(`${VERDICT[a.event]}${all > 0 ? ` (${comments})` : ""}`);
  }
  const count = (n: number, one: string, many: string) => {
    if (n > 0) words.push(n === 1 ? one : `${n} ${many}`);
  };
  const of = (kind: Approved["kind"]) => approved.filter((a) => a.kind === kind);
  count(of("comment").length, "a comment", "comments");
  count(of("reply").length, "a reply", "replies");
  const threads = of("resolve").map((a) => p.actions[a.of]);
  const resolved = threads.filter((a) => a?.kind === "resolve" && a.resolved).length;
  count(resolved, "a thread resolved", "threads resolved");
  count(threads.length - resolved, "a thread reopened", "threads reopened");
  return words.join(", ");
}
