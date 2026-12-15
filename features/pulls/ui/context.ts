// Lines of a file in a PR as context items (docs/specs/context-picker.md 7, code-references.md 5):
// the person chooses them in a `pulls.lines` view and adds them to a chat, or picks a `pr` chip
// that has lines and a commit. The server reads them at send time through pulls.fileAt; `h` is
// a fingerprint of the lines as the view showed them, so a change since is said.

import {
  formatLineRange,
  linesHash,
  numberedLines,
  splitLines,
  type ContextKind,
  type ContextOption,
  type LineRange,
} from "@dev-hub/core/client";
import { FileCodeIcon } from "lucide-react";
import { OLD, parsePrTarget, rangeText } from "./pr-link.ts";
import { knownProject, loadProjects, type FileAt } from "./lines-data.ts";

/** Characters kept free for the server's heading and notes ("Lines 1–9 of … in PR #1 (…)", two notes). */
const NOTES = 300;

export type SideLine = { line: number; text: string };

/** The lines a read has, by number: the whole new file, or the old lines the patch holds. */
export function linesOf(file: Pick<FileAt, "side" | "text" | "lines">): SideLine[] {
  if (file.side === "base") return file.lines ?? [];
  return splitLines(file.text ?? "").map((text, i) => ({ line: i + 1, text }));
}

/** The item for lines of a file in a PR; `commit` is the full sha, `h` the hash of the lines shown. */
export function prOption(
  ref: {
    project: string;
    projectName?: string;
    number: number;
    path: string;
    side: "head" | "base";
    commit: string;
  },
  range: LineRange,
  h?: string,
): ContextOption {
  const name = ref.path.split("/").at(-1);
  return {
    kind: "pr",
    target: `${ref.number}/${formatLineRange(ref.path, range)}`,
    params: {
      project: ref.project,
      commit: ref.commit,
      ...(ref.side === "base" ? { side: "base" } : {}),
      ...(h ? { h } : {}),
    },
    title: `#${ref.number} ${name}:${rangeText(range)}${ref.side === "base" ? OLD : ""}`,
    // The pick tip names the project the lines are from.
    ...(ref.projectName ? { detail: ref.projectName } : {}),
  };
}

/** The item and its size for a selection, from the lines the view showed. */
export function prSelectionItem(
  ref: Parameters<typeof prOption>[0],
  shown: readonly SideLine[],
  selection: LineRange,
) {
  const within = shown.filter((l) => l.line >= selection.from && l.line <= selection.to);
  const texts = within.map((l) => l.text);
  return {
    option: prOption(ref, selection, linesHash(texts)),
    /** What the message carries: the numbered lines, and room for its heading and notes. */
    characters:
      numberedLines(selection.from, texts).length +
      NOTES +
      ref.path.length +
      (ref.projectName?.length ?? 36),
  };
}

/** The kind the picker knows PR lines by: their own two modes, no Recent. */
export const prContext: ContextKind = {
  kind: "pr",
  label: "Lines of a PR's file",
  icon: FileCodeIcon,
  // Lines are chosen in a lines view, not searched.
  search: () => [],
  // A chip is an item only when it names lines and a commit: lines that follow the head would
  // not be the lines the person saw, so an unpinned chip is not picked (open it, choose, add).
  fromMention: (target, params, scope) => {
    const ref = parsePrTarget(target, params);
    // The project the link names, else the chat's: by its id, so the same lines are one item
    // whether the link said a name or an id.
    const named = params.project ?? scope.project;
    if (!ref?.path || !ref.range || !ref.commit || !named) return null;
    void loadProjects();
    const project = knownProject(named);
    return prOption(
      {
        project: project?.id ?? named,
        projectName: project?.name,
        number: ref.number,
        path: ref.path,
        side: ref.side,
        commit: ref.commit,
      },
      ref.range,
    );
  },
  defaultMode: "full",
  recent: false,
  modes: [
    { mode: "full", label: "Lines", hint: "The lines' text, numbered, read when you send" },
    { mode: "link", label: "Link only", hint: "Just the link, for an agent with dev-hub tools" },
  ],
};
