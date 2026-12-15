// A candidate as context for a chat (T-54, docs/specs/hiring-discuss.md):
// "Chat with recruiter" pins the candidate the person is looking at, or all
// of them, to the recruiter's chat, and core's hub.context reads it here. The
// first message carries the candidate; later ones say whether it moved since
// the revision that chat last got, the note and the widened fields with it.

import type { ContextProvider } from "@dev-hub/core";
import type { Candidate } from "./contract.ts";
import { quoted, requesterOf } from "./recruiter.ts";
import { createHiringStore, type HiringStore } from "./store.ts";
import { widenedBetween, type Widened } from "./verbs/revisions.ts";

/** The target that stands for every waiting candidate and open brief. */
export const ALL_CANDIDATES = "all";

const titleOf = (c: Candidate) => `Candidate ${c.name} · revision ${c.revision}`;

const widenedLines = (widened: Widened[]) =>
  widened.map((w) => `- ${w.field}: ${w.before ?? "(none)"} → ${w.after ?? "(none)"}`);

function brief(c: Candidate): string {
  return [
    `The person is looking at candidate "${c.name}" (${c.id}, project ${c.projectId}), ` +
      `revision ${c.revision}, ${c.status}. Read it with hiring.get and what changed with ` +
      "hiring.changes; revise it with hiring.update.",
    quoted("Why it was proposed", c.reason),
    c.asks.length > 0
      ? `It asks for: ${c.asks.map((a) => a.field).join(", ")}.`
      : "It asks for nothing that widens what agents may do.",
    `Its file at revision ${c.revision}:`,
    c.content,
  ].join("\n");
}

/** What a chat that got `sent` last gets now: unchanged, or each revision's note and the widening. */
function since(store: HiringStore, c: Candidate, sent: number): string {
  if (sent >= c.revision) {
    return (
      `Unchanged since revision ${c.revision} of candidate "${c.name}" (${c.id}, project ` +
      `${c.projectId}), which this chat last got. The person is looking at it.`
    );
  }
  const all = store.revisions(c.id);
  const then = all.find((r) => r.revision === sent);
  const notes = all
    .filter((r) => r.revision > sent)
    .map((r) => `- revision ${r.revision}: ${r.note ?? "(no note)"}`);
  const widened = then ? widenedBetween(then.content, c.content) : [];
  return [
    `Revised since revision ${sent} of candidate "${c.name}" (${c.id}, project ` +
      `${c.projectId}), which this chat last got: the person is looking at revision ` +
      `${c.revision}, ${c.status}. Read the diff with hiring.changes (since ${sent}).`,
    "Its revisions since:",
    ...notes,
    widened.length > 0 ? "Widening fields that changed:" : "No widening field changed.",
    ...widenedLines(widened),
  ].join("\n");
}

function everything(store: HiringStore): string {
  const waiting = store.list({ status: "waiting" });
  const open = store.requests({}).filter((r) => r.status === "open");
  return [
    "The person is looking at every candidate and brief.",
    waiting.length > 0 ? "Waiting candidates:" : "No candidate is waiting.",
    ...waiting.map(
      (c) =>
        `- "${c.name}" (${c.id}, project ${c.projectId}), revision ${c.revision}` +
        (c.asks.length > 0 ? `, asks for ${c.asks.map((a) => a.field).join(", ")}` : ""),
    ),
    open.length > 0 ? "Open briefs:" : "No brief is open.",
    ...open.map((r) =>
      quoted(`- Brief ${r.id} for project ${r.projectId}, from ${requesterOf(r)}; need`, r.need),
    ),
    "Read one with hiring.get; the declined ones with hiring.list.",
  ].join("\n");
}

export const candidateContext: ContextProvider = {
  kind: "candidate",
  read: async ({ target, params, chat, sending }, mode, ctx) => {
    const store = createHiringStore(ctx.db);
    if (target === ALL_CANDIDATES) return { title: "All candidates", text: everything(store) };
    const c = store.get(target);
    if (!c || (params.project && params.project !== c.projectId)) return null;
    if (mode !== "changes" || !chat) return { title: titleOf(c), text: brief(c) };
    const key = `${chat.kind}:${chat.id}`;
    const sent = store.sentTo(c.id, key);
    // What a chat got goes on record only when the block goes with a message.
    if (sending) store.recordSent(c.id, key, c.revision);
    return { title: titleOf(c), text: sent === null ? brief(c) : since(store, c, sent) };
  },
};
