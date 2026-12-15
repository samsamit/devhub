// Settings in the browser: one floating page the shell draws, with a
// navigation of pages. The shell has its own (Features, Projects, Project
// settings, Agents);
// a feature adds pages through `defineFeatureUi({ settings })` and parts of
// the shell's own pages through `settingsParts` (types in `feature-ui.ts`).
// `openSettings` is the one way to open it from code, at a page and
// optionally at one item of that page; the shell reads the state here.
//
// A page with an edit under way says so (`useUnsavedSettings`): leaving it
// then (another page or item, or closing) waits for the user's "Discard",
// which the shell asks for.

import { useEffect, useSyncExternalStore } from "react";

/** The shell's own pages: a feature's page can't take a `hub.` id. */
export const SETTINGS_FEATURES = "hub.features";
/** The shell's Appearance page (docs/specs/appearance.md 8). */
export const SETTINGS_APPEARANCE = "hub.appearance";
/**
 * The shell's Projects page: the project list, which a feature that keeps it
 * draws with a `settingsParts` entry (adding, editing, removing a project).
 */
export const SETTINGS_PROJECTS = "hub.projects";
/**
 * The shell's Project settings page: a project picker, then that project's
 * settings: its customisations (P8) and the parts features add
 * (`projectSettings`). Its item is `projectSettingsItem(project, part?)`;
 * without one it shows the project chosen last.
 */
export const SETTINGS_PROJECT_SETTINGS = "hub.projectSettings";
/**
 * The Projects page's item for adding a project (an empty state's "Add a
 * project folder"): the part that keeps the list puts focus in its field.
 */
export const SETTINGS_PROJECTS_ADD = "add";

const PROJECT_ITEM = "project/";

/**
 * The Project settings page's item for one project, at one part when named:
 * a customisation's `<feature>.<name>` or a feature part's id. Open it with
 * `openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(...))`; given
 * to the Projects page (where projects' settings used to be) it goes there too.
 */
export const projectSettingsItem = (project: string, part?: string): string =>
  `${PROJECT_ITEM}${encodeURIComponent(project)}${part ? `/${encodeURIComponent(part)}` : ""}`;

/** The project and part a Project settings item names, or null for any other item. */
export function readProjectSettingsItem(
  item: string | undefined,
): { project: string; part?: string } | null {
  if (!item?.startsWith(PROJECT_ITEM)) return null;
  const [project, part] = item.slice(PROJECT_ITEM.length).split("/");
  if (!project) return null;
  return {
    project: decodeURIComponent(project),
    ...(part ? { part: decodeURIComponent(part) } : {}),
  };
}
export const SETTINGS_AGENTS = "hub.agents";

/** The navigation's usual groups, so features spell them alike; a page may name another. */
export const SETTINGS_GROUPS = { general: "General", work: "Work", agents: "Agents" } as const;

export type SettingsState = {
  open: boolean;
  /** The page asked for; null leaves the choice to the shell (its first page, or the list on a phone). */
  page: string | null;
  /** One thing on that page, in the page's own terms (e.g. a schedule's id). */
  item: string | undefined;
};

let state: SettingsState = { open: false, page: null, item: undefined };
const listeners = new Set<() => void>();
/** The edits under way on the page shown, one mark per component that has one. */
const unsaved = new Set<symbol>();
/** Where the user asked to go while an edit was under way, until they discard it or stay. */
let pending: SettingsState | null = null;

const notify = () => {
  for (const l of listeners) l();
};
const same = (a: SettingsState, b: SettingsState) =>
  a.open === b.open && a.page === b.page && a.item === b.item;

function go(next: SettingsState, discard: boolean) {
  if (same(next, state)) {
    if (pending) {
      pending = null;
      notify();
    }
    return;
  }
  if (state.open && unsaved.size > 0 && !discard) {
    pending = next;
    notify();
    return;
  }
  pending = null;
  state = next;
  notify();
}

/**
 * Opens Settings: at `page` (a page's id) when given, and at `item` of it,
 * which the page reads as its `item` prop. Calling it for the page already
 * shown moves within that page (no `item`: back to its start). While the
 * page shown has an unsaved edit the move waits for the user's "Discard";
 * `discard` skips that (the edit was just saved, or its item deleted).
 */
export function openSettings(page?: string, item?: string, options?: { discard?: boolean }): void {
  if (page === SETTINGS_PROJECTS && readProjectSettingsItem(item)) page = SETTINGS_PROJECT_SETTINGS;
  go({ open: true, page: page ?? null, item: page ? item : undefined }, options?.discard === true);
}

/** Closes Settings, e.g. before a page opens a view in a pane; an unsaved edit is asked about first. */
export function closeSettings(options?: { discard?: boolean }): void {
  go({ ...state, open: false }, options?.discard === true);
}

export const getSettings = (): SettingsState => state;

export function subscribeSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** For the shell: whether Settings is open, and where. */
export function useSettings(): SettingsState {
  return useSyncExternalStore(subscribeSettings, getSettings, getSettings);
}

/**
 * For a settings page: while `dirty`, the page holds an edit that leaving
 * would lose (a draft not saved yet), so the shell asks before it leaves.
 */
export function useUnsavedSettings(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const mark = Symbol("unsaved");
    unsaved.add(mark);
    return () => void unsaved.delete(mark);
  }, [dirty]);
}

const getPending = () => pending;

/** For the shell: where the user asked to go while an edit was under way, or null. */
export function usePendingSettings(): SettingsState | null {
  return useSyncExternalStore(subscribeSettings, getPending, getPending);
}

/** For the shell: the user's answer to "discard the unsaved edit?": go where they asked, or stay. */
export function answerPendingSettings(discard: boolean): void {
  const next = pending;
  if (!next) return;
  pending = null;
  if (discard) {
    state = next;
  }
  notify();
}
