// Workspaces in the browser (workspaces.md 5): a project's setting and its
// checked workspaces, read through workspaces.setting and workspaces.list and
// read again when a workspace, the setting or one of the project's tickets
// changes (their events), or after a reconnect. The list runs git checks, so
// it is read per project on screen, not kept for every project.

import { callVerb, errorText, listenToHub, type HubEvent } from "@dev-hub/core/client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CheckedCheckout, CheckedWorkspace, Setting } from "../contract.ts";
import { remember } from "./open.ts";

export type Loaded<T> =
  | { state: "loading" }
  | { state: "ready"; value: T }
  | { state: "error"; message: string };

/** Whether an event may change what a project's workspaces read as. */
export function concerns(event: HubEvent, project: string): boolean {
  const e = event as {
    type: string;
    projectId?: string;
    workspace?: { projectId: string };
    ticket?: { projectId: string };
    checkout?: { projectId: string };
  };
  if (e.type === "workspaces.checkoutUpserted") return e.checkout?.projectId === project;
  if (e.type === "workspaces.checkoutRemoved") return e.projectId === project;
  if (e.type === "workspaces.upserted") return e.workspace?.projectId === project;
  if (e.type === "workspaces.removed" || e.type === "workspaces.setting")
    return e.projectId === project;
  if (e.type === "tickets.upserted") return e.ticket?.projectId === project;
  return e.type === "tickets.removed";
}

/** Reads `load` now, again on a concerning event (at most one read at a time) and on reconnect. */
function useLive<T>(project: string, load: () => Promise<T>): [Loaded<T>, () => void] {
  const [state, setState] = useState<Loaded<T>>({ state: "loading" });
  const loadRef = useRef(load);
  loadRef.current = load;
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const reload = useCallback(() => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = loadRef
      .current()
      .then(
        (value) => setState({ state: "ready", value }),
        (error: unknown) => setState({ state: "error", message: errorText(error) }),
      )
      .finally(() => {
        running.current = null;
        if (again.current) {
          again.current = false;
          reload();
        }
      });
  }, []);
  useEffect(() => {
    setState({ state: "loading" });
    reload();
    return listenToHub({
      onEvent: (event) => {
        if (concerns(event, project)) reload();
      },
      onReconnect: reload,
    });
  }, [project, reload]);
  return [state, reload];
}

export const useSetting = (project: string) =>
  useLive(project, () =>
    callVerb<{ setting: Setting }>("workspaces.setting", { projectId: project }).then(
      (r) => r.setting,
    ),
  );

export const useWorkspaces = (project: string, ticketId?: string) =>
  useLive(project, () =>
    callVerb<{ workspaces: CheckedWorkspace[] }>("workspaces.list", {
      projectId: project,
      ...(ticketId ? { ticketId } : {}),
    }).then((r) => r.workspaces),
  );

export const useCheckouts = (project: string) =>
  useLive(project, () =>
    callVerb<{ checkouts: CheckedCheckout[] }>("workspaces.checkouts", { projectId: project }).then(
      (r) => r.checkouts,
    ),
  );

export type SettingDraft = {
  kind: Setting["kind"];
  where: string;
  branch: string;
  base: string;
  setup: string;
  custom: string;
};

/** A command line as the form shows it: the command, then its arguments, split at spaces. */
export const lineOf = (c: { command: string; args: string[] } | null) =>
  c ? [c.command, ...c.args].join(" ") : "";

const words = (line: string) => line.split(/\s+/).filter((w) => w !== "");

export function draftOf(s: Setting): SettingDraft {
  return {
    kind: s.kind,
    where: s.worktree.where,
    branch: s.worktree.branch,
    base: s.worktree.base ?? "",
    setup: lineOf(s.worktree.setup),
    custom: lineOf(s.custom),
  };
}

/** Saves a draft with workspaces.setSetting: each command line goes as a list of words. */
export function saveSetting(project: string, d: SettingDraft, was: SettingDraft) {
  return callVerb<{ setting: Setting }>("workspaces.setSetting", {
    projectId: project,
    kind: d.kind,
    worktree: {
      where: d.where.trim(),
      branch: d.branch.trim(),
      base: d.base.trim() || null,
      // Unchanged, it stays as stored (and is confirmed again); cleared, it goes.
      ...(d.setup !== was.setup ? { setup: words(d.setup).length ? words(d.setup) : null } : {}),
    },
    ...(d.custom !== was.custom ? { custom: words(d.custom).length ? words(d.custom) : null } : {}),
  });
}

/** The person's Confirm of a pinned command that changed: kind as it is, the files as they are now. */
export const confirmSetting = (project: string, kind: Setting["kind"]) =>
  callVerb<{ setting: Setting }>("workspaces.setSetting", {
    projectId: project,
    kind,
    confirm: true,
  });

export const removeWorkspace = (project: string, workspaceId: string) =>
  callVerb("workspaces.remove", { projectId: project, workspaceId });

export const removeCheckout = (project: string, checkoutId: string) =>
  callVerb("workspaces.removeCheckout", { projectId: project, checkoutId });

/**
 * One ticket's workspace with its checks, for the ticket's page, which knows
 * only the ticket: its project is found among the projects with
 * workspaces.get (stored records, no checks), then that one is checked.
 */
export function useTicketWorkspace(ticketId: string): Loaded<CheckedWorkspace | null> {
  const [state, setState] = useState<Loaded<CheckedWorkspace | null>>({ state: "loading" });
  const project = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    // A field write doesn't change whether it can go; a move to or from done may.
    let category: string | undefined;
    const categoryChanged = (t: { category?: string }) => {
      const changed = category !== undefined && t.category !== category;
      category = t.category;
      return changed || t.category === undefined;
    };
    const read = async () => {
      if (!project.current) {
        const { projects } = await callVerb<{ projects: { id: string }[] }>("projects.list", {});
        for (const p of projects) {
          const { workspace } = await callVerb<{ workspace: { projectId: string } | null }>(
            "workspaces.get",
            { projectId: p.id, ticketId },
          );
          if (workspace) {
            project.current = p.id;
            break;
          }
        }
      }
      if (!project.current) return null;
      const { workspaces } = await callVerb<{ workspaces: CheckedWorkspace[] }>("workspaces.list", {
        projectId: project.current,
        ticketId,
      });
      const found = workspaces[0] ?? null;
      // Its menus say why it can't be opened, once its page checked it.
      remember(ticketId, found);
      return found;
    };
    const reload = () =>
      void read().then(
        (value) => live && setState({ state: "ready", value }),
        (error: unknown) => live && setState({ state: "error", message: errorText(error) }),
      );
    reload();
    const stop = listenToHub({
      onEvent: (event) => {
        const e = event as {
          type: string;
          ticketId?: string;
          workspace?: { ticketId: string };
          ticket?: { id: string; category?: string };
        };
        if (
          e.workspace?.ticketId === ticketId ||
          (e.type === "workspaces.removed" && e.ticketId === ticketId) ||
          (e.type === "tickets.upserted" && e.ticket?.id === ticketId && categoryChanged(e.ticket))
        ) {
          reload();
        }
      },
      onReconnect: reload,
    });
    return () => {
      live = false;
      stop();
    };
  }, [ticketId]);
  return state;
}

/**
 * A setting proposal's Edit (docs/specs/setting-proposals.md 4): the proposed
 * values a project's setting form takes at once, then the person's to save. A
 * form that is open hears of it (`useProposedEdit`); one that opens right after
 * reads it in `openingDraft`. Nobody used it within PREFILL_MS: it is dropped.
 */
export const PREFILL_MS = 5_000;
let proposed: { project: string; patch: Partial<SettingDraft>; at: number } | null = null;
let editVersion = 0;
const editListeners = new Set<() => void>();

/** The proposal's patch for the project while it is fresh; null when none or too old. */
function fresh(project: string): Partial<SettingDraft> | null {
  if (proposed && Date.now() - proposed.at > PREFILL_MS) proposed = null;
  return proposed?.project === project ? proposed.patch : null;
}

/** A command line the form's parser (split at whitespace) reads back as the same words. */
const representable = (words: string[]) => words.every((w) => w !== "" && !/\s/.test(w));

export function proposeEdit(project: string, input: Record<string, unknown>): void {
  const w = (input.worktree ?? {}) as Record<string, unknown>;
  const patch: Partial<SettingDraft> = {};
  let lossy = false;
  const line = (v: unknown) => {
    if (v === null) return "";
    if (!Array.isArray(v)) return undefined;
    // The form has no quoting: an argument with a space would split when saved.
    if (!representable(v as string[])) lossy = true;
    return (v as string[]).join(" ");
  };
  if (typeof input.kind === "string") patch.kind = input.kind as SettingDraft["kind"];
  if (typeof w.where === "string") patch.where = w.where;
  if (typeof w.branch === "string") patch.branch = w.branch;
  if (w.base !== undefined) patch.base = typeof w.base === "string" ? w.base : "";
  const setup = line(w.setup);
  if (setup !== undefined) patch.setup = setup;
  const custom = line(input.custom);
  if (custom !== undefined) patch.custom = custom;
  // Better an unfilled form than one that saves something else than was proposed.
  proposed = lossy ? null : { project, patch, at: Date.now() };
  editVersion++;
  for (const l of editListeners) l();
}

/** The draft a project's form opens with: the proposed values once, when Edit just asked for them. */
export function openingDraft(project: string, saved: SettingDraft): SettingDraft {
  const patch = fresh(project);
  if (!patch) return saved;
  proposed = null;
  return { ...saved, ...patch };
}

/**
 * For a form that is already open: runs `apply` with the proposal's values when
 * Edit asks for them (not for one `openingDraft` took on mounting).
 */
export function useProposedEdit(project: string, apply: (patch: Partial<SettingDraft>) => void) {
  const version = useSyncExternalStore(subscribeEdits, () => editVersion);
  const [seen, setSeen] = useState(version);
  const latest = useRef(apply);
  latest.current = apply;
  useEffect(() => {
    if (seen === version) return;
    setSeen(version);
    const patch = fresh(project);
    if (!patch) return;
    proposed = null;
    latest.current(patch);
  }, [version, seen, project]);
}

function subscribeEdits(listener: () => void) {
  editListeners.add(listener);
  return () => void editListeners.delete(listener);
}
