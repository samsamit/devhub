// Branch sync's part of Needs you (core's needs-you.ts, docs/specs/branch-sync.md 7): each
// project's problem that waits for the person.

import {
  useItem,
  type ItemState,
  type NeedsYouCardProps,
  type NeedsYouEntry,
  type NeedsYouKind,
} from "@dev-hub/core/client";
import { Badge } from "@dev-hub/core/ui";
import { FolderSyncIcon } from "lucide-react";
import { useState } from "react";
import type { SyncProject } from "../contract.ts";
import { countsOf, startLoading, syncStore } from "./data.ts";
import { ProblemActions, ProblemBody } from "./Problem.tsx";

function SyncCard({ id, gone, onAnswering, onFailed, onOpen }: NeedsYouCardProps) {
  const now = useItem(syncStore, id);
  // A card on its way out stays as it was.
  const [last, setLast] = useState(now);
  if (now?.problem && now !== last) setLast(now);
  const project = now?.problem ? now : last;
  if (!project?.problem) return null;
  const { setting, problem, name } = project;
  const title = `Can't sync ${setting.branch} with ${setting.remote}`;
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm" data-sync-problem={id}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <FolderSyncIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <h3 className="min-w-0 flex-1 basis-40 truncate font-medium" title={title}>
          {title}
        </h3>
        <Badge
          variant="outline"
          className="border-transparent bg-status-waiting-soft text-status-waiting"
        >
          Branch sync
        </Badge>
        <p className="w-full min-w-0 text-xs break-words text-muted-foreground">
          {[name, countsOf(project)].filter(Boolean).join(", ")}
        </p>
      </div>
      <ProblemBody project={project} problem={problem} />
      <ProblemActions
        problem={problem}
        off={gone !== null}
        onAnswering={onAnswering}
        onFailed={onFailed}
        onOpenSession={(session) => onOpen({ kind: "session", params: { id: session } })}
      />
    </div>
  );
}

const entriesOf = (state: ItemState<SyncProject>): readonly NeedsYouEntry[] =>
  [...state.items.values()].flatMap(({ id, problem }) =>
    problem?.state === "asking" ? [{ id, since: problem.since }] : [],
  );

let last: { state: ItemState<SyncProject> | null; items: readonly NeedsYouEntry[] } = {
  state: null,
  items: [],
};

export const syncKind: NeedsYouKind = {
  kind: "sync",
  Card: SyncCard,
  read: () => {
    const state = syncStore.getState();
    if (state !== last.state) last = { state, items: entriesOf(state) };
    return last.items;
  },
  subscribe: (listener) => {
    const end = startLoading();
    const off = syncStore.subscribe(listener);
    return () => {
      off();
      end();
    };
  },
  // The problem itself gone: a later sync went through, nobody answered it.
  gone: (id) => (syncStore.getState().items.get(id)?.problem ? "answered" : "withdrawn"),
};
