// Confirming the deletion of a session (with its subsessions) or a group.
// It opens next to the row it's about (anchored to the sidebar row marked
// `data-sidebar-node`), not in the middle of the page. Panes showing a
// deleted session close wherever it was deleted (data.ts).

import { TREE_NODE, treeExpansion, useItem } from "@dev-hub/core/client";
import {
  Button,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
} from "@dev-hub/core/ui";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { errorText, groupsStore, removeGroup, removeSession, sessionsStore } from "./data.ts";
import { confirming, useValue } from "./section-state.ts";
import { GROUP, nodeId } from "./sidebar.ts";
import { canStopSession } from "./status.tsx";

/** How many subsessions sit below `id`, at any depth. */
function countBelow(id: string): number {
  const { items, ids } = sessionsStore.getState();
  const below = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const sid of ids) {
      const parent = items.get(sid)?.parentId;
      if (parent && below.has(parent) && !below.has(sid)) {
        below.add(sid);
        grew = true;
      }
    }
  }
  return below.size - 1;
}

export function ConfirmDelete() {
  const pending = useValue(confirming);
  const session = useItem(sessionsStore, pending?.kind === "session" ? pending.id : "");
  const group = useItem(groupsStore, pending?.kind === "group" ? pending.id : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const close = () => {
    confirming.set(null);
    setBusy(false);
    setError(undefined);
  };

  const confirm = () => {
    if (!pending) return;
    setBusy(true);
    setError(undefined);
    const done =
      pending.kind === "session"
        ? removeSession(pending.id)
        : removeGroup(pending.id).then(() => treeExpansion.forget([nodeId(GROUP, pending.id)]));
    done.then(close, (e: unknown) => {
      setBusy(false);
      setError(errorText(e));
    });
  };

  const open = pending !== null && (session !== undefined || group !== undefined);
  const titleId = useId();
  const descriptionId = useId();
  // The row the confirmation belongs to; kept while it animates closed.
  const anchor = useRef<HTMLElement | null>(null);
  if (pending) {
    const row = document.querySelector<HTMLElement>(
      `[${TREE_NODE}="${nodeId(pending.kind === "group" ? GROUP : "session", pending.id)}"]`,
    );
    if (row) anchor.current = row;
  }
  // What the dialog says, kept while it animates closed after the item is gone.
  const shown = useRef<{ title: string; description: ReactNode; action: string } | null>(null);
  if (session) {
    const below = countBelow(session.id);
    shown.current = {
      title: `Delete “${session.title}”?`,
      action: "Delete session",
      description: (
        <>
          {below > 0
            ? `It and its ${below} subsession${below === 1 ? "" : "s"} leave dev-hub`
            : "It leaves dev-hub"}
          {canStopSession(session) ? ", and it stops first" : ""}. Claude Code keeps its own
          transcript, so you can still resume it in a terminal
          {session.claudeSessionId ? (
            <>
              {" with "}
              <code className="font-mono text-xs break-all">
                claude --resume {session.claudeSessionId}
              </code>
            </>
          ) : null}
          .
        </>
      ),
    };
  } else if (group) {
    const { ids, items } = sessionsStore.getState();
    const members = ids.filter((sid) => {
      const s = items.get(sid);
      return s?.groupId === group.id && s.parentId === null;
    }).length;
    shown.current = {
      title: `Delete the group “${group.name}”?`,
      action: "Delete group",
      description:
        members === 0
          ? "The group is empty."
          : members === 1
            ? "Its session stays and goes back under its project."
            : `Its ${members} sessions stay and go back under their projects.`,
    };
  }
  const content = shown.current;

  return (
    <Popover
      open={open}
      modal
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />
      <PopoverContent
        role="alertdialog"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        side="right"
        align="start"
        collisionPadding={8}
        className="w-80"
      >
        <PopoverHeader>
          <PopoverTitle id={titleId} className="break-words">
            {content?.title}
          </PopoverTitle>
          <PopoverDescription id={descriptionId}>{content?.description}</PopoverDescription>
        </PopoverHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={confirm}>
            {busy ? "Deleting…" : content?.action}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
