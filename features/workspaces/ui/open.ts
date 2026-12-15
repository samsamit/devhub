// Opening a ticket's workspace (T-83): in the person's editor through
// workspaces.openInEditor (T-78's setting, read through projects.editor and
// kept live by projects' `projects.editor` event, whose `editor` is its name),
// and in the file browser through workspaces.reveal. Offered in every ticket
// menu (`itemActions`) once the ticket's provided workspaces.path field is set,
// and in the ticket page's header. Menus know a workspace is missing or broken
// once its ticket page has checked it (until the workspace changes); before
// that the server refuses, and the ticket page, which a menu elsewhere opens,
// shows why until the person leaves it.

import {
  callVerb,
  errorText,
  listenToHub,
  observable,
  openSettings,
  openView,
  revealLabel,
  type HubEvent,
} from "@dev-hub/core/client";
import type { RowAction } from "@dev-hub/core/ui";
import { FolderSearchIcon, SquarePenIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { PATH_FIELD, type CheckedWorkspace } from "../contract.ts";

/** projects' Settings page for the editor (Settings → Files). */
export const FILES_SETTINGS = "projects.files";

/** The editor's name; null when none is set; undefined while it isn't known. */
export const editorName = observable<string | null | undefined>(undefined);
let loads = 0;

async function loadEditor(): Promise<void> {
  const mine = ++loads;
  const out = await callVerb<{ editor: string | null }>("projects.editor", {}).catch(() => null);
  if (mine === loads) editorName.set(out ? out.editor : undefined);
}

/** The workspaces a ticket page checked, by ticket, until the workspace changes. */
const checkedByTicket = new Map<string, CheckedWorkspace>();
export const remember = (ticketId: string, w: CheckedWorkspace | null) =>
  w ? checkedByTicket.set(ticketId, w) : checkedByTicket.delete(ticketId);

function onEvent(event: HubEvent) {
  const e = event as {
    type: string;
    editor?: string | null;
    ticketId?: string;
    workspace?: { ticketId: string };
  };
  if (e.type === "projects.editor") {
    loads++;
    editorName.set(e.editor ?? null);
  } else if (e.type === "workspaces.upserted" && e.workspace) {
    checkedByTicket.delete(e.workspace.ticketId);
  } else if (e.type === "workspaces.removed" && e.ticketId) {
    checkedByTicket.delete(e.ticketId);
  }
}

let users = 0;
let stopListening: (() => void) | undefined;

/** Keeps the editor's name and what pages checked live until the returned function runs. */
export function holdOpening(): () => void {
  if (users++ === 0) {
    stopListening = listenToHub({ onEvent, onReconnect: () => void loadEditor() });
    void loadEditor();
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

/** Mounted while the feature runs, so a menu knows the editor's name when it opens. */
export function OpeningHolder() {
  useEffect(holdOpening, []);
  return null;
}

export const useEditorName = () =>
  useSyncExternalStore(editorName.subscribe, editorName.get, editorName.get);

/** "Open workspace in VS Code"; with no editor set, the entry that opens the setting. */
export const openLabel = (name: string | null | undefined) =>
  name === null ? "Open workspace in an editor…" : `Open workspace in ${name ?? "your editor"}`;
/** "Show workspace in Finder". */
export const revealWorkspaceLabel = () => revealLabel().replace("Show", "Show workspace");

/** Why a workspace can't be opened, from its check; null when it can (or isn't known). */
export const whyNot = (w: Pick<CheckedWorkspace, "status" | "kind"> | undefined) =>
  w?.status === "missing"
    ? "its folder is gone"
    : w?.status === "broken" && w.kind === "worktree"
      ? "it isn't a usable checkout"
      : null;

// --- Opening ------------------------------------------------------------------------

type Action = "editor" | "reveal";

/** The last failure to open, for that ticket page's header, until the person leaves it. */
export const openFailure = observable<{
  ticketId: string;
  action: Action;
  message: string;
} | null>(null);

/** The ticket whose workspace is being opened now. */
const opening = observable<string | null>(null);
export const useOpening = (ticketId: string) =>
  useSyncExternalStore(opening.subscribe, () => opening.get() === ticketId);

const VERBS: Record<Action, string> = {
  editor: "workspaces.openInEditor",
  reveal: "workspaces.reveal",
};

/**
 * Opens the ticket's workspace in the editor (with none set, the setting) or the file browser.
 * A second ask while one runs does nothing; `showFailure` sends the person where it shows.
 */
export async function openWorkspace(
  action: Action,
  projectId: string,
  ticketId: string,
  showFailure?: () => void,
): Promise<void> {
  if (action === "editor" && editorName.get() === null) return openSettings(FILES_SETTINGS);
  if (opening.get() !== null) return;
  openFailure.set(null);
  opening.set(ticketId);
  try {
    await callVerb(VERBS[action], { projectId, ticketId });
  } catch (error) {
    openFailure.set({ ticketId, action, message: errorText(error) });
    showFailure?.();
  } finally {
    opening.set(null);
  }
}

let ending: ReturnType<typeof setTimeout> | undefined;

/** This ticket's failure; leaving where it shows ends it (unless that comes right back). */
export function useOpenFailure(ticketId: string) {
  const failed = useSyncExternalStore(openFailure.subscribe, openFailure.get, openFailure.get);
  const mine = failed?.ticketId === ticketId ? failed : null;
  useEffect(() => {
    if (!mine) return;
    clearTimeout(ending);
    return () => {
      ending = setTimeout(() => {
        if (openFailure.get() === mine) openFailure.set(null);
      });
    };
  }, [mine]);
  return mine;
}

/** A ticket menu's entries: its workspace in the editor and in the file browser. */
export function workspaceActions(ticketId: string, item?: unknown): RowAction[] {
  const ticket = item as { projectId?: unknown; fields?: Record<string, unknown> } | undefined;
  const projectId = ticket?.projectId;
  const path = ticket?.fields?.[PATH_FIELD];
  if (typeof projectId !== "string" || typeof path !== "string" || !path) return [];
  const name = editorName.get();
  const known = whyNot(checkedByTicket.get(ticketId));
  const toTicket = () => openView({ kind: "ticket", params: { id: ticketId } }, "center");
  const entry = (
    action: Action,
    label: string,
    icon: typeof SquarePenIcon,
    why: string | null,
  ): RowAction => ({
    type: "item",
    label: why ? `${label}: ${why}` : label,
    icon,
    disabled: why !== null,
    onSelect: () => void openWorkspace(action, projectId, ticketId, toTicket),
  });
  return [
    // With no editor set it opens the setting, whatever the folder's state.
    entry("editor", openLabel(name), SquarePenIcon, name === null ? null : known),
    entry("reveal", revealWorkspaceLabel(), FolderSearchIcon, known),
  ];
}
