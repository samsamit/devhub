// The person's writes to GitHub (ADR 0009, ticket-page.md 8): comment, reply in a review
// thread, resolve or unresolve a thread, review, merge. Each is `agents: false`: core refuses
// every agent caller (in-session tools, `devhub mcp`, the CLI, an unpaired call), so only a
// paired browser writes. Each sends one mutation of write.ts through the person's gh, then
// drops the PR's cached detail and asks the poll to read the repo again soon.

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { safeUrl } from "../detail.ts";
import type { Outcome, Sender, Write, Written } from "../send.ts";

/** GitHub's own limit for a comment's or review's body. */
export const BODY_MAX = 65_536;

const ALONE =
  "The person's alone: core refuses it to agents (the lead, roles, sessions, devhub mcp and " +
  "the CLI), so an agent can't call it; only the person, in the dev-hub UI, writes to GitHub.";

export const target = {
  projectId: z.string().describe("The project's id (projects.list)."),
  number: z
    .number()
    .int()
    .min(1)
    .max(2 ** 31 - 1)
    .describe("The PR's number in the project's repo (2731 for #2731)."),
};

/** What one argument to gh may hold safely (Linux caps one at 128 KiB). */
const BYTES_MAX = 120_000;

export const text = (what: string) =>
  z
    .string()
    .max(BODY_MAX, `${what} is at most ${BODY_MAX} characters`)
    .refine(
      (s) => Buffer.byteLength(s, "utf8") <= BYTES_MAX,
      `${what} is too long to send (at most ${BYTES_MAX} bytes)`,
    )
    .refine((s) => !s.includes("\u0000"), `${what} can't hold a NUL character`);
export const body = (what: string) =>
  text(what).refine((s) => s.trim().length > 0, `${what} can't be empty`);

export const threadId = z
  .string()
  .regex(/^[A-Za-z0-9_=-]{1,128}$/, "not a review thread id")
  .describe("The review thread's id, as pulls.pullRequest gives it (threads[].id).");

const UrlOutput = z.object({
  url: z.string().nullable().describe("What was written, on GitHub (https), or null."),
});

/** A commit's oid: 40 hex digits. */
export const oid = z.string().regex(/^[0-9a-f]{40}$/, "not a commit oid (40 hex digits)");

/** At most this many line comments in one review. */
export const COMMENTS_MAX = 50;

/** A line comment of a review: where it goes, and what it says. */
export const lineComment = z.object({
  path: z.string().min(1).max(4096).describe("The file's path in the PR (pulls.pullRequestFiles)."),
  line: z
    .number()
    .int()
    .min(1)
    .describe("The line it is on (the last of a range), as numbered on its side."),
  startLine: z
    .number()
    .int()
    .min(1)
    .nullable()
    .optional()
    .describe("The first line of a range, on the same side; omit for one line."),
  side: z
    .enum(["right", "left"])
    .default("right")
    .describe("right: the new file (added or unchanged lines); left: the old (removed lines)."),
  body: body("A line comment").describe("The comment, Markdown."),
});

/** A sent outcome's value, or VerbFailure with its words. */
const sent = (out: Outcome<Written>): Written => {
  if (out.status !== "sent") throw new VerbFailure(out.error);
  return out.value;
};

export function writeVerbs(sender: Sender) {
  const { prOf, send } = sender;
  const write = async (projectId: string, number: number, w: Write) =>
    sent(await sender.write(projectId, number, w));

  const comment = defineVerb({
    name: "pulls.comment",
    risk: "write",
    agents: false,
    scope: { project: "projectId" },
    description:
      "Posts a comment on a pull request's conversation on GitHub, through the person's own " +
      `gh, as their GitHub account. ${ALONE} Gives the comment's link.`,
    input: z.object({ ...target, body: body("A comment").describe("The comment, Markdown.") }),
    output: UrlOutput,
    run: async ({ projectId, number, body }) => {
      const { url } = await write(projectId, number, { kind: "comment", body });
      return { url };
    },
  });

  const reply = defineVerb({
    name: "pulls.reply",
    risk: "write",
    agents: false,
    scope: { project: "projectId" },
    description:
      "Replies in a review thread of a pull request on GitHub (a thread on a line of code), " +
      `through the person's own gh. ${ALONE} Gives the reply's link.`,
    input: z.object({
      ...target,
      threadId,
      body: body("A reply").describe("The reply, Markdown."),
    }),
    output: UrlOutput,
    run: async ({ projectId, number, threadId, body }) => {
      const { url } = await write(projectId, number, { kind: "reply", threadId, body });
      return { url };
    },
  });

  const resolveThread = defineVerb({
    name: "pulls.resolveThread",
    risk: "write",
    agents: false,
    scope: { project: "projectId" },
    description:
      "Resolves a review thread of a pull request on GitHub (resolved: true), or unresolves " +
      `it (false), through the person's own gh. ${ALONE} Gives whether it is resolved now.`,
    input: z.object({
      ...target,
      threadId,
      resolved: z.boolean().describe("true: resolve it; false: unresolve it."),
    }),
    output: UrlOutput.extend({
      resolved: z.boolean().describe("Whether the thread is resolved now, as GitHub says."),
    }),
    run: async ({ projectId, number, threadId, resolved }) => {
      const out = await write(projectId, number, { kind: "resolve", threadId, resolved });
      return { url: null, resolved: out.resolved ?? resolved };
    },
  });

  const review = defineVerb({
    name: "pulls.review",
    risk: "write",
    agents: false,
    scope: { project: "projectId" },
    description:
      "Submits a review of a pull request on GitHub: approve, requestChanges or comment, with " +
      "a body (required but for approve) and any line comments (on lines the diff holds, at " +
      "`commit` when given, else the head), through the person's own gh, in one call: it " +
      "lands whole or not at all. GitHub doesn't let anyone approve or request changes on " +
      `their own PR. ${ALONE} Gives the review's link.`,
    input: z
      .object({
        ...target,
        event: z
          .enum(["approve", "requestChanges", "comment"])
          .describe("approve; requestChanges; comment (a review without a verdict)."),
        body: text("A review").describe("The review's body, Markdown; may be empty to approve."),
        commit: oid
          .optional()
          .describe("The commit the line comments are on (a PR commit); omit for the head."),
        comments: z
          .array(lineComment)
          .max(COMMENTS_MAX)
          .default([])
          .describe(`Line comments, at most ${COMMENTS_MAX}.`),
      })
      .refine((i) => i.event === "approve" || i.body.trim().length > 0, {
        message: "A review can't be empty, but for approve",
        path: ["body"],
      }),
    output: UrlOutput,
    run: async ({ projectId, number, event, body, commit, comments }) => {
      const { url } = await write(projectId, number, {
        kind: "review",
        event,
        body,
        commit: commit ?? null,
        comments: comments.map((c) => ({ ...c, startLine: c.startLine ?? null })),
      });
      return { url };
    },
  });

  const METHODS = { merge: "MERGE", squash: "SQUASH", rebase: "REBASE" } as const;
  const merge = defineVerb({
    name: "pulls.merge",
    risk: "write",
    agents: false,
    scope: { project: "projectId" },
    description:
      "Merges an open, ready pull request on GitHub (merge, squash or rebase), through the " +
      "person's own gh, after the person confirmed it (confirm: true). expectedHead is the " +
      "head commit the person saw (pulls.pullRequest's pr.headOid): GitHub refuses the merge " +
      "when the branch moved since, and refuses it when the base's rules don't allow it yet " +
      `(GitHub's words come back). ${ALONE} Gives the PR's link and its state.`,
    input: z.object({
      ...target,
      method: z.enum(["merge", "squash", "rebase"]).describe("How GitHub merges it."),
      expectedHead: z
        .string()
        .regex(/^[0-9a-f]{40}$/, "not a commit oid (40 hex digits)")
        .describe("The head commit's oid the person saw (pulls.pullRequest's pr.headOid)."),
      confirm: z.literal(true).describe("The person confirmed this merge: true."),
    }),
    output: UrlOutput.extend({
      state: z
        .enum(["open", "merged", "closed"])
        .describe("The PR's state after it, as GitHub says."),
    }),
    run: async ({ projectId, number, method, expectedHead }) => {
      const { repo, pr } = prOf(projectId, number);
      // Whether it is open and ready is GitHub's to say: the poll's copy may be minutes old.
      const data = await send(
        repo,
        number,
        "merge",
        { id: pr.nodeId, method: METHODS[method], head: expectedHead },
        { files: true },
      );
      const after = data.mergePullRequest?.pullRequest;
      if (!after) {
        throw new VerbFailure(
          "GitHub gave no answer about the merge; it may or may not have happened: read the " +
            "pull request again to see.",
        );
      }
      const state: "open" | "merged" | "closed" =
        after.state === "OPEN" ? "open" : after.state === "CLOSED" ? "closed" : "merged";
      return { url: safeUrl(after?.url), state };
    },
  });

  return [comment, reply, resolveThread, review, merge];
}
