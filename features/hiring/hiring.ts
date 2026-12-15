// Hiring's shared steps: finding a candidate in its project, and where a hire
// would go (the destination plugin folder and the agent file already there).
// Other features are reached only through their verbs (D8): harness (files),
// sessions (a decline's reason).

import { sep } from "node:path";
import { VerbFailure, type VerbContext } from "@dev-hub/core";
import type { Candidate, Destination, HiringEvent } from "./contract.ts";
import { recruiterSessionId, send } from "./recruiter.ts";
import type { HiringStore } from "./store.ts";

export async function call<T>(ctx: VerbContext, name: string, input: unknown): Promise<T> {
  if (!ctx.call) throw new Error("hiring needs ctx.call to reach other features");
  return (await ctx.call(name, input)) as T;
}

export const emit = (ctx: VerbContext, event: HiringEvent) => ctx.emit(event);

/** The candidate, checked to be in the project the call names (its scope field). */
export function candidateIn(store: HiringStore, projectId: string, id: string): Candidate {
  const candidate = store.get(id);
  if (!candidate || candidate.projectId !== projectId) {
    throw new VerbFailure(`there is no candidate "${id}" in project ${projectId}`);
  }
  return candidate;
}

/**
 * Candidates whose hire is under way. dev-hub runs in one process, so this
 * keeps a hire whole: hiring.update and hiring.decline refuse a candidate held
 * here, and so does a second hire.
 */
const held = new Set<string>();
export const hiringNow = {
  claim: (id: string) => {
    if (held.has(id)) return false;
    held.add(id);
    return true;
  },
  release: (id: string) => void held.delete(id),
  refuse: (id: string) => {
    if (held.has(id)) throw new VerbFailure("the candidate is being hired right now");
  },
};

export function waiting(candidate: Candidate): void {
  if (candidate.status !== "waiting") {
    throw new VerbFailure(`the candidate ${candidate.name} is ${candidate.status} already`);
  }
}

type PluginDir = { name: string; path: string; place?: string };
type HarnessFile = { kind: string; name: string; scope: string; path: string };

export type Target = {
  /** The plugin folder the hire writes into. */
  plugin: PluginDir;
  /** The agent file of the same name already there, for a change. */
  file: { path: string; content: string } | null;
};

/** Whether a path has a `.claude` folder in it: no hire ever writes into one. */
export const inClaudeFolder = (path: string) => path.split(sep).includes(".claude");

/**
 * Where a candidate of this name would be hired to in the project: the
 * destination's plugin folder as harness.list reports it, and the agent file
 * already there. Refused while that library isn't loaded.
 */
export async function targetOf(
  ctx: VerbContext,
  projectId: string,
  name: string,
  to: Destination,
): Promise<Target> {
  const listed = await call<{ files: HarnessFile[]; plugins: PluginDir[] }>(ctx, "harness.list", {
    projectId,
  });
  const plugin = listed.plugins.find((p) => (p.place ?? "library") === to);
  if (!plugin) {
    throw new VerbFailure(
      to === "library"
        ? "dev-hub's library isn't loaded, so there is nowhere to hire to"
        : "the project's personal library isn't loaded (library.personal says why)",
    );
  }
  const existing = listed.files.find(
    (f) => f.kind === "agent" && f.scope === to && f.name === `${plugin.name}:${name}`,
  );
  if (!existing) return { plugin, file: null };
  const read = await call<{ content: string }>(ctx, "harness.read", {
    projectId,
    path: existing.path,
  });
  return { plugin, file: { path: existing.path, content: read.content } };
}

/**
 * Tells the sessions around a decided candidate (its proposer, its requester
 * and the recruiter, each once) and closes the brief it answered. Best effort:
 * a session may be gone; the decision stays on the candidate.
 */
export async function tellDecided(
  ctx: VerbContext,
  store: HiringStore,
  candidate: Candidate,
  text: string,
): Promise<void> {
  const recruiter = recruiterSessionId(store);
  const to = new Set(
    [
      store.proposerSession(candidate.id),
      store.requesterOf(candidate.id, recruiter),
      recruiter,
    ].filter((id): id is string => Boolean(id)),
  );
  for (const id of to) await send(ctx, id, text);
  if (candidate.requestId) {
    const request = store.setRequest(candidate.requestId, "closed");
    if (request) emit(ctx, { type: "hiring.requestUpserted", request });
  }
}
