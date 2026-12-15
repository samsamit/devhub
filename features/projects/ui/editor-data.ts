// Where files open and the external editor in the browser (docs/specs/file-view.md): read through
// projects.editor while something shows it, kept live by the `projects.editor` event, changed
// only through projects.setEditor (P4). Also the last failure to open, which the place the person
// is sent to shows (never in view params: those go into the URL).

import {
  callVerb,
  errorText,
  listenToHub,
  observable,
  openSettings,
  type HubEvent,
} from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type { EditorPreset, EditorSetting, Opens } from "../editor.ts";

/** The Files page in Settings. */
export const FILES_SETTINGS = "projects.files";

export type EditorState =
  | { state: "loading" }
  | { state: "error"; message: string }
  | ({ state: "ready"; presets: EditorPreset[] } & EditorSetting);

export const editorState = observable<EditorState>({ state: "loading" });
let loads = 0;

export async function loadEditor(): Promise<void> {
  const mine = ++loads;
  try {
    const out = await callVerb<EditorSetting & { presets: EditorPreset[] }>("projects.editor", {});
    if (mine === loads) editorState.set({ state: "ready", ...out });
  } catch (error) {
    if (mine === loads) editorState.set({ state: "error", message: errorText(error) });
  }
}

const apply = ({ opens, command, editor, source }: EditorSetting) => {
  // An answer still on its way is older than this.
  loads++;
  const now = editorState.get();
  const presets = now.state === "ready" ? now.presets : [];
  editorState.set({ state: "ready", presets, opens, command, editor, source });
};

function onEvent(event: HubEvent) {
  if (event.type === "projects.editor") apply(event as unknown as EditorSetting);
}

let users = 0;
let stopListening: (() => void) | undefined;

/** Keeps the setting loaded and live until the returned function runs. */
export function holdEditor(): () => void {
  if (users++ === 0) {
    stopListening = listenToHub({ onEvent, onReconnect: () => void loadEditor() });
    void loadEditor();
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

export function useEditor(): EditorState {
  useEffect(holdEditor, []);
  return useSyncExternalStore(editorState.subscribe, editorState.get, editorState.get);
}

export async function saveEditor(change: {
  opens?: Opens;
  command?: string[] | null;
}): Promise<void> {
  apply(await callVerb<EditorSetting>("projects.setEditor", change));
}

/** The editor's name, or null when there is none (or it isn't known yet). */
export const editorNameOf = (s: EditorState) => (s.state === "ready" ? s.editor : null);

/** What an entry that opens the editor says, in menus and on buttons. */
export const openInLabel = (s: EditorState) =>
  editorNameOf(s) ? `Open in ${editorNameOf(s)}` : "Open in an editor…";

// --- Opening ------------------------------------------------------------------------

/** The last time the editor didn't open, until it opens or the person leaves where it shows. */
export const editorFailure = observable<{
  project: string;
  path?: string;
  message: string;
} | null>(null);

export type FileTarget = {
  project: string;
  /** Relative to the project; left out, the project's folder. */
  path?: string;
  range?: { from: number; to: number };
};

/** What is being opened now: dev-hub watches a moment whether the editor stops with an error. */
const opening = observable<FileTarget | null>(null);
const same = (a: FileTarget | null, b: FileTarget) =>
  a !== null && a.project === b.project && a.path === b.path;

/** Whether this file (or folder) is being opened in the editor now. */
export const useOpening = (target: FileTarget): boolean =>
  useSyncExternalStore(opening.subscribe, () => same(opening.get(), target));

/**
 * Opens a file, or the project's folder, in the external editor. A second ask for one that is
 * being opened does nothing. With none set it opens the
 * setting. When the editor fails, `here` shows the file in dev-hub, with the error above it; a
 * folder opens the setting with the error.
 */
export async function openInEditor(target: FileTarget, here?: () => void): Promise<void> {
  const { project, path, range } = target;
  if (same(opening.get(), target)) return;
  editorFailure.set(null);
  const now = editorState.get();
  if (now.state === "ready" && !now.command) return openSettings(FILES_SETTINGS);
  opening.set(target);
  try {
    await callVerb("projects.openInEditor", {
      id: project,
      ...(path === undefined ? {} : { path, ...(range ? { line: range.from } : {}) }),
    });
  } catch (error) {
    editorFailure.set({
      project,
      ...(path === undefined ? {} : { path }),
      message: errorText(error),
    });
    if (path === undefined) openSettings(FILES_SETTINGS);
    else here?.();
  } finally {
    if (opening.get() === target) opening.set(null);
  }
}

let ending: ReturnType<typeof setTimeout> | undefined;

/** The failure to show for this file, or, without a path, for any project's folder (in Settings). */
export function useEditorFailure(at: { project?: string; path?: string }) {
  const failed = useSyncExternalStore(
    editorFailure.subscribe,
    editorFailure.get,
    editorFailure.get,
  );
  const mine =
    failed !== null &&
    failed.path === at.path &&
    (at.project === undefined || failed.project === at.project);
  // Seen: leaving where it shows ends it, unless that comes right back (StrictMode's second mount).
  useEffect(() => {
    if (!mine) return;
    clearTimeout(ending);
    return () => {
      ending = setTimeout(() => {
        if (editorFailure.get() === failed) editorFailure.set(null);
      });
    };
  }, [mine, failed]);
  return mine ? failed : null;
}

// --- A proposal's Edit ----------------------------------------------------------------

/** The values a setting proposal's Edit puts in the form, once (docs/specs/setting-proposals.md 4). */
export const proposedEdit = observable<{ opens?: Opens; command?: string[] | null } | null>(null);
