// A candidate's record (docs/specs/hiring-discuss.md): its revisions with the
// note each came with, what changed between two of them, and its notes, the
// messages between the recruiter and the requester (plus, read-only, the
// thread entries T-49's Discuss wrote). The person talks to the recruiter in
// its chat (T-54); nothing here writes a file. A message's author comes from
// the call (the recruiter's session or the requester's), never from the input.

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { asksOf, parseAgent } from "../candidate.ts";
import { ThreadEntry, type Author } from "../contract.ts";
import { candidateIn, emit, waiting } from "../hiring.ts";
import { isRecruiter, liveRecruiter, recruiterSessionId, send } from "../recruiter.ts";
import { createHiringStore } from "../store.ts";

const ids = {
  projectId: z.string().min(1).describe("The candidate's project."),
  candidateId: z.string().min(1).describe("The candidate (hiring.list)."),
};

const Widened = z.object({
  field: z.string().describe("The field."),
  before: z.string().nullable().describe("Its value then; null: it wasn't there."),
  after: z.string().nullable().describe("Its value after; null: it is gone."),
});
export type Widened = z.infer<typeof Widened>;

/** The asked-for fields that differ between two files: added, changed or removed. */
export function widenedBetween(before: string, after: string): Widened[] {
  const asks = (content: string) => {
    const parsed = parseAgent(content);
    return new Map(
      asksOf("problem" in parsed ? {} : parsed.frontmatter).map((a) => [a.field, a.value]),
    );
  };
  const a = asks(before);
  const b = asks(after);
  const fields = [...new Set([...a.keys(), ...b.keys()])];
  return fields
    .filter((f) => a.get(f) !== b.get(f))
    .map((field) => ({ field, before: a.get(field) ?? null, after: b.get(field) ?? null }));
}

export const message = defineVerb({
  name: "hiring.message",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "A message between the recruiter and the session that asked for a waiting candidate " +
    "(its requester), about the need itself. From the recruiter it goes to the requester; " +
    "from the requester, to the recruiter. It is kept with the candidate as a note, where the " +
    "person sees it. Refused to any other session. Agents get back { id, delivered } (the " +
    "entry's id), not the text; the UI and the CLI get the entry.",
  input: z.object({
    ...ids,
    candidateId: z.string().min(1).describe("The waiting candidate (hiring.list)."),
    text: z.string().trim().min(1).max(4000).describe("What you say."),
  }),
  output: z.object({
    entry: ThreadEntry.describe("The message, as kept with the candidate."),
    delivered: z.boolean().describe("Whether it reached the other side's session."),
  }),
  agentReply: ({ entry, delivered }) => ({ id: entry.id, delivered }),
  run: async ({ projectId, candidateId, text }, ctx) => {
    const store = createHiringStore(ctx.db);
    const candidate = candidateIn(store, projectId, candidateId);
    waiting(candidate);
    const recruiter = recruiterSessionId(store);
    const requester = store.requesterOf(candidateId, recruiter);
    let author: Author;
    let to: string | null;
    if (isRecruiter(ctx)) {
      if (!requester) {
        throw new VerbFailure(
          `${candidate.name} has no requester to ask (the person proposed it, or its ` +
            "session is unknown); ask the person in your chat",
        );
      }
      author = "recruiter";
      to = requester;
    } else if (ctx.session && ctx.session === requester) {
      author = "requester";
      to = await liveRecruiter(ctx);
    } else {
      throw new VerbFailure(
        "only the recruiter and the session that asked for this candidate message about it",
      );
    }
    const entry = store.addEntry({
      candidateId: candidate.id,
      revision: candidate.revision,
      author,
      sessionId: ctx.session ?? null,
      part: null,
      quote: null,
      text,
    });
    if (!entry) throw new VerbFailure(`the candidate ${candidate.name} is no longer waiting`);
    emit(ctx, { type: "hiring.threadAdded", entry });
    const delivered = to
      ? await send(
          ctx,
          to,
          `[hiring] About candidate "${candidate.name}" (${candidate.id}, project ` +
            `${projectId}), the ${author} says (their words, quoted):\n` +
            `${text
              .split("\n")
              .map((l) => `> ${l}`)
              .join("\n")}\n\n` +
            "Answer with hiring.message (projectId and candidateId as here).",
        )
      : false;
    return { entry, delivered };
  },
});

export const thread = defineVerb({
  name: "hiring.thread",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "A candidate's notes, oldest first: messages between the recruiter and the requester, " +
    "and the comments and replies of its earlier discussion thread, each with the revision " +
    "it was written at. The person's chat with the recruiter is the recruiter's session, not " +
    "this. Reads only.",
  input: z.object(ids),
  output: z.object({ entries: z.array(ThreadEntry).describe("Oldest first.") }),
  run: async ({ projectId, candidateId }, ctx) => {
    const store = createHiringStore(ctx.db);
    candidateIn(store, projectId, candidateId);
    return { entries: store.thread(candidateId) };
  },
});

const Version = z.object({
  revision: z.number().int().describe("The revision."),
  content: z.string().describe("The agent file at that revision."),
});

export const changes = defineVerb({
  name: "hiring.changes",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "What changed in a candidate between two revisions: both files, and `widened`, each " +
    "field that widens what agents may do (tools, skills, any beyond name, description, " +
    "model, effort, systemPrompt and color) that was added, changed or removed. `to` " +
    "defaults to the current revision and `since` to the one before it; `since` is null in " +
    "the output when there is nothing earlier. Reads only.",
  input: z.object({
    ...ids,
    since: z.number().int().min(1).optional().describe("The earlier revision."),
    to: z.number().int().min(1).optional().describe("The later revision; default: the current."),
  }),
  output: z.object({
    since: Version.nullable().describe("The file then; null when there is nothing to compare."),
    now: Version.describe("The file at `to`."),
    widened: z.array(Widened).describe("The widening fields that differ, in file order."),
  }),
  run: async ({ projectId, candidateId, since, to }, ctx) => {
    const store = createHiringStore(ctx.db);
    const candidate = candidateIn(store, projectId, candidateId);
    const at = (revision: number) => {
      const found = store.revision(candidateId, revision);
      if (!found) throw new VerbFailure(`there is no revision ${revision} of ${candidate.name}`);
      return found;
    };
    const now = to ? at(to) : { revision: candidate.revision, content: candidate.content };
    const from = since ?? now.revision - 1;
    if (from >= now.revision) {
      throw new VerbFailure(`since (${from}) must come before revision ${now.revision}`);
    }
    const then = from >= 1 ? at(from) : null;
    return { since: then, now, widened: then ? widenedBetween(then.content, now.content) : [] };
  },
});

export const revisions = defineVerb({
  name: "hiring.revisions",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "A candidate's revisions, oldest first: when each came, the note it came with (what " +
    "changed and why; none for the first), and the widening fields it changed. Read one " +
    "revision's file with hiring.changes. Reads only.",
  input: z.object(ids),
  output: z.object({
    revisions: z
      .array(
        z.object({
          revision: z.number().int().describe("The revision."),
          note: z.string().nullable().describe("What changed and why; null for the first."),
          createdAt: z.string().describe("ISO timestamp."),
          widened: z.array(Widened).describe("Widening fields it changed from the one before."),
        }),
      )
      .describe("Oldest first."),
  }),
  run: async ({ projectId, candidateId }, ctx) => {
    const store = createHiringStore(ctx.db);
    candidateIn(store, projectId, candidateId);
    const all = store.revisions(candidateId);
    return {
      revisions: all.map((r, i) => ({
        revision: r.revision,
        note: r.note,
        createdAt: r.createdAt,
        widened: i === 0 ? [] : widenedBetween(all[i - 1]!.content, r.content),
      })),
    };
  },
});
