// The Add bar of a file view (docs/specs/context-picker.md 4): core's CodeExcerptBar, given
// what is the file's own: the lines' item, their link and the project's name. The chat is
// core's to name; this never names one.

import {
  formatLineRange,
  formatMention,
  linesHash,
  numberedLines,
  type LineRange,
  type PaneId,
  type ViewRef,
} from "@dev-hub/core/client";
import { CodeExcerptBar } from "@dev-hub/core/ui";
import { lineOption } from "./lines.ts";
import { projectsStore } from "./store.ts";

/** Characters kept free for the server's heading and notes ("Lines 1–9 of … in project …", two notes). */
const NOTES = 300;

/** The hash and the item for a selection, from the lines the view showed. */
export function selectionItem(
  project: string,
  path: string,
  lines: readonly string[],
  selection: LineRange,
  projectName?: string,
) {
  const shown = lines.slice(selection.from - 1, selection.to);
  return {
    option: lineOption(project, path, selection, linesHash(shown), projectName),
    /**
     * What the message carries for them, as the server writes it: the numbered lines, and
     * room for its heading (the path and project) and notes.
     */
    characters:
      numberedLines(selection.from, shown).length +
      NOTES +
      path.length +
      (projectName?.length ?? 36),
  };
}

export function AddBar({
  project,
  projectName,
  path,
  lines,
  selection,
  cited,
  onSelect,
  view,
  pane,
}: {
  /** The project's id. */
  project: string;
  /** Its name for people; the link names the project by it when known, else by id. */
  projectName?: string;
  path: string;
  /** The file's lines, as the view shows them. */
  lines: readonly string[];
  /** The lines marked now, already within the file. */
  selection: LineRange | null;
  /** The lines the link cites, when it does. */
  cited?: LineRange;
  onSelect: (range: LineRange | null) => void;
  /** This view, as the pane shows it: the target is found from it. */
  view: ViewRef;
  pane: PaneId;
}) {
  return (
    <CodeExcerptBar
      project={project}
      projectName={projectName}
      nameOf={(id) => projectsStore.getState().items.get(id)?.name}
      count={lines.length}
      selection={selection}
      cited={cited}
      onSelect={onSelect}
      item={(range) => selectionItem(project, path, lines, range, projectName)}
      link={(range, inProject) =>
        formatMention(
          "file",
          formatLineRange(path, range),
          inProject ? { project: projectName ?? project } : {},
        )
      }
      view={view}
      pane={pane}
    />
  );
}
