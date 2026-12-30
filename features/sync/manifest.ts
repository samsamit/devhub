// Branch sync (docs/specs/branch-sync.md, ADR 0020): keeps a project's main branch in step with
// its remote while the person has it on for the project. `createSyncFeature` takes a clock in tests.

import { defineFeature, type Clock } from "@dev-hub/core";
import { createEngine } from "./engine.ts";
import { migrations } from "./store.ts";
import { options, setSetting } from "./verbs/setting.ts";
import { investigate, now, skip, status } from "./verbs/sync.ts";

export function createSyncFeature(input: { clock?: Clock } = {}) {
  const engine = createEngine(input);
  return defineFeature({
    name: "sync",
    description:
      "Keeps a project's main branch in step with its remote, per project and off until the " +
      "person switches it on (sync.setSetting; an agent proposes it with settings.propose). On " +
      "its interval dev-hub fetches and moves the local branch only when nothing can be lost; it " +
      "never pushes, stashes, resets or discards. With new commits on both sides it replays the " +
      "local ones on the remote's when every one applies cleanly (the setting's rebase, on by " +
      "default), which gives them new hashes and keeps the old tip at " +
      "refs/dev-hub/before-sync/<branch>. Uncommitted changes, a merge or rebase under way, files " +
      "in the way, a conflict, local merges or signed commits, or a failed sign-in block it, and " +
      "sync.status says which; while a session is at work in the project folder it waits. " +
      "sync.now syncs at once. A blocked sync is the project's one open problem: the person sees " +
      "it in Needs you, or, when they chose that, a session looks into it first; they skip it " +
      "(sync.skip) or start a session on it (sync.investigate), both theirs alone.",
    summary: "Keeps a project's main branch up to date with its remote, when it is safe.",
    requires: ["projects"],
    verbs: [
      status(engine),
      options,
      setSetting(engine),
      now(engine),
      skip(engine),
      investigate(engine),
    ],
    migrations,
    start: (ctx) => engine.start(ctx),
    stop: () => engine.stop(),
    on: {
      "projects.removed": (event) => engine.removed(String(event.id)),
      "sessions.upserted": (event) =>
        engine.sessionSeen(event.session as { id: string; status: string }),
      "sessions.removed": (event) => engine.sessionGone(String(event.id)),
    },
  });
}

export default createSyncFeature();
