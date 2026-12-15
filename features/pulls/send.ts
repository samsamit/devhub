// The one way pulls writes to GitHub (ADR 0009, 0019): the person's write verbs (verbs/write.ts)
// and an approved proposal (verbs/proposals.ts) both send through here, so a proposal never
// writes what the person couldn't. Each write is one mutation of write.ts through the person's
// gh; afterwards the PR's cached copies go and the poll reads the repo again soon.

import { VerbFailure, type Clock } from "@dev-hub/core";
import { readDetail, safeUrl } from "./detail.ts";
import { GhError, type Runner } from "./gh.ts";
import type { Poller } from "./poller.ts";
import {
  GitHubRefused,
  mutate,
  type DraftThread,
  type MutationAnswers,
  type MutationName,
  type MutationVariables,
} from "./write.ts";

/** How much of GitHub's refusal is passed on. */
const REFUSAL_MAX = 300;

/** What a write came to: sent, refused (nothing happened), or not known (GitHub didn't answer). */
export type Outcome<T> =
  | { status: "sent"; value: T }
  | { status: "failed" | "unknown"; error: string };

/** One write, as the person's verbs and an approved proposal ask for it. */
export type Write =
  | { kind: "comment"; body: string }
  | { kind: "reply"; threadId: string; body: string }
  | { kind: "resolve"; threadId: string; resolved: boolean }
  | {
      kind: "review";
      event: "approve" | "requestChanges" | "comment";
      body: string;
      /** The commit its line comments are on; null: the head. */
      commit: string | null;
      comments: {
        path: string;
        line: number;
        startLine: number | null;
        side: "left" | "right";
        body: string;
      }[];
    };

/** What a write gives back: its link on GitHub, and for a resolve whether it is resolved now. */
export type Written = { url: string | null; resolved?: boolean };

const EVENTS = {
  approve: "APPROVE",
  requestChanges: "REQUEST_CHANGES",
  comment: "COMMENT",
} as const;
const SIDES = { left: "LEFT", right: "RIGHT" } as const;

export function createSender(poller: Poller, clock: Clock, gh: Runner) {
  /** The repo and the poll's copy of the PR; refused when the poll doesn't know it. */
  function prOf(projectId: string, number: number) {
    const repo = poller.repoFor(projectId);
    const pr = poller.stored(repo, number);
    if (!pr) {
      throw new VerbFailure(
        `pulls doesn't know ${repo}#${number} yet; check again (pulls.refresh) once GitHub has it.`,
      );
    }
    return { repo, pr };
  }

  /**
   * Refuses a review thread that isn't on this PR (projectId and number then mean what they
   * say): checked against the PR's detail, read now unless a copy is cached.
   */
  async function ownThread(repo: string, number: number, threadId: string) {
    const key = `${repo}#${number}`;
    const has = (threads: readonly { id: string }[] | undefined) =>
      !!threads?.some((t) => t.id === threadId);
    if (has(poller.prDetails.get(key)?.value.threads)) return;
    let threads: readonly { id: string }[] | undefined;
    try {
      threads = (await readDetail(gh, repo, number, clock.now())).detail?.threads;
    } catch (error) {
      if (!(error instanceof GhError)) throw error;
      throw new VerbFailure(poller.failureWords(repo, error.failure));
    }
    if (!has(threads)) throw new VerbFailure(`That review thread isn't on ${key}.`);
  }

  /** Sends one mutation; on success the PR's copies go and the poll reads the repo soon. */
  async function attempt<K extends MutationName>(
    repo: string,
    number: number,
    name: K,
    variables: MutationVariables[K],
    drop: { files?: boolean } = {},
  ): Promise<Outcome<MutationAnswers[K]>> {
    let answer: MutationAnswers[K];
    try {
      answer = await mutate(gh, name, variables, clock.now());
    } catch (error) {
      if (error instanceof GitHubRefused) {
        const words = error.message.replace(/\s+/g, " ").trim().slice(0, REFUSAL_MAX);
        return { status: "failed", error: `GitHub refused it: ${words}` };
      }
      if (!(error instanceof GhError)) throw error;
      poller.noted(repo, { failure: error.failure });
      if (error.failure.kind === "network") {
        return {
          status: "unknown",
          error:
            `GitHub didn't answer (${error.failure.detail}); the write may or may not have ` +
            "happened: read the pull request again to see.",
        };
      }
      return { status: "failed", error: poller.failureWords(repo, error.failure) };
    }
    const key = `${repo}#${number}`;
    poller.prDetails.delete(key);
    if (drop.files) poller.prFiles.delete(key);
    poller.soon(repo);
    return { status: "sent", value: answer };
  }

  /** As attempt, throwing VerbFailure with its words when it isn't sent. */
  async function send<K extends MutationName>(
    repo: string,
    number: number,
    name: K,
    variables: MutationVariables[K],
    drop: { files?: boolean } = {},
  ): Promise<MutationAnswers[K]> {
    const out = await attempt(repo, number, name, variables, drop);
    if (out.status !== "sent") throw new VerbFailure(out.error);
    return out.value;
  }

  /**
   * One write on a PR, as an outcome: a thread not on the PR, or the PR unknown, is `failed`
   * before anything is sent.
   */
  async function write(
    projectId: string,
    number: number,
    w: Write,
    /** The repo the write was meant for: refused when the project reads another now. */
    meant?: string,
  ): Promise<Outcome<Written>> {
    let target: ReturnType<typeof prOf>;
    try {
      target = prOf(projectId, number);
      if (meant !== undefined && target.repo !== meant) {
        throw new VerbFailure(`the project now reads ${target.repo}, not ${meant}`);
      }
      if (w.kind === "reply" || w.kind === "resolve") {
        await ownThread(target.repo, number, w.threadId);
      }
    } catch (error) {
      if (!(error instanceof VerbFailure)) throw error;
      return { status: "failed", error: error.message };
    }
    const { repo, pr } = target;
    const map = <T>(out: Outcome<T>, to: (value: T) => Written): Outcome<Written> =>
      out.status === "sent" ? { status: "sent", value: to(out.value) } : out;
    switch (w.kind) {
      case "comment":
        return map(
          await attempt(repo, number, "comment", { id: pr.nodeId, body: w.body }),
          (d) => ({
            url: safeUrl(d.addComment?.commentEdge?.node?.url),
          }),
        );
      case "reply":
        return map(
          await attempt(repo, number, "reply", { thread: w.threadId, body: w.body }),
          (d) => ({ url: safeUrl(d.addPullRequestReviewThreadReply?.comment?.url) }),
        );
      case "resolve":
        return w.resolved
          ? map(await attempt(repo, number, "resolve", { thread: w.threadId }), (d) => ({
              url: null,
              resolved: d.resolveReviewThread?.thread?.isResolved ?? true,
            }))
          : map(await attempt(repo, number, "unresolve", { thread: w.threadId }), (d) => ({
              url: null,
              resolved: d.unresolveReviewThread?.thread?.isResolved ?? false,
            }));
      case "review": {
        const threads = w.comments.map((c): DraftThread => ({
          path: c.path,
          line: c.line,
          side: SIDES[c.side],
          ...(c.startLine !== null && c.startLine !== c.line
            ? { startLine: c.startLine, startSide: SIDES[c.side] }
            : {}),
          body: c.body,
        }));
        return map(
          await attempt(repo, number, "review", {
            id: pr.nodeId,
            event: EVENTS[w.event],
            body: w.body,
            commit: w.commit,
            threads,
          }),
          (d) => ({ url: safeUrl(d.addPullRequestReview?.pullRequestReview?.url) }),
        );
      }
    }
  }

  return { prOf, ownThread, send, write };
}

export type Sender = ReturnType<typeof createSender>;
