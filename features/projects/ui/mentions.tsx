// File and path mentions (docs/specs/mentions.md 3): a file in a project
// (`src/a.ts:42`, in the chat's project or the link's `?project=`) opens a
// read-only preview in the right pane or the person's editor, as they set
// (docs/specs/file-view.md 2); any absolute path (`/tmp/shots`,
// `~/.dev-hub/library`) reveals itself in the file browser. Both cards say
// whether the thing exists, from `projects.pathInfo` (a stat, no content),
// asked once per path while the page is open. A best-effort match that
// doesn't exist stays plain text; a link to one shows as missing.

import {
  callVerb,
  errorText,
  matchAll,
  openMention,
  pickable,
  splitLineRange,
  useItemState,
  useMentionChat,
  usePaneId,
  type MentionFinder,
  type MentionKind,
  type LineRange,
  type MentionProps,
} from "@dev-hub/core/client";
import { MentionChip } from "@dev-hub/core/ui";
import { FileIcon, FolderIcon, SquarePenIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { Project } from "../project.ts";
import { holdProjects } from "./load.ts";
import { editorNameOf, openInEditor, openInLabel, useEditor, useOpening } from "./editor-data.ts";
import { fileOption, fileView, lineOption, rangeText } from "./lines.ts";
import { projectsStore } from "./store.ts";

export type PathInfo = {
  path: string;
  exists: boolean;
  kind: "file" | "dir" | "other" | null;
  size: number | null;
};

/** How long an answer that a path exists is kept; one that it doesn't is never kept. */
const KEEP_MS = 20_000;
const infos = new Map<string, { at: number; info: Promise<PathInfo | null> }>();

/**
 * What a path is, asked again once the answer is KEEP_MS old; a path that
 * doesn't exist (yet) or a failed ask is asked again next time, so a folder
 * an agent makes after naming it shows once its card is looked at.
 */
export function loadPathInfo(path: string, now = Date.now()): Promise<PathInfo | null> {
  const held = infos.get(path);
  if (held && now - held.at < KEEP_MS) return held.info;
  const info = callVerb<PathInfo>("projects.pathInfo", { path }).then(
    (answer) => {
      if (!answer.exists) infos.delete(path);
      return answer;
    },
    () => {
      infos.delete(path);
      return null;
    },
  );
  infos.set(path, { at: now, info });
  return info;
}

/** For tests: forgets the paths asked. */
export const forgetPathInfos = () => infos.clear();

/** What a path is, and the function that asks again (a card being opened). */
function usePathInfo(path: string | null): [PathInfo | null | undefined, () => void] {
  const [info, setInfo] = useState<{ path: string; info: PathInfo | null }>();
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    void loadPathInfo(path).then((next) => live && setInfo({ path, info: next }));
    return () => {
      live = false;
    };
  }, [path, asks]);
  return [path && info?.path === path ? info.info : undefined, () => setAsks((n) => n + 1)];
}

export const sizeText = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const KIND_LABEL = { file: "File", dir: "Folder", other: "Other" } as const;

// --- Paths --------------------------------------------------------------------

/**
 * An absolute path (two parts at least) or ~/…, not inside a word, a URL or a
 * relative path. Bounded, so a long run of agent text stays linear.
 */
const ABSOLUTE = /(?<![\w/.~:@+\])-])((?:~|\/[\w@.+-]{1,255})(?:\/[\w@.+-]{1,255}){1,64}\/?)/;

/** Where a stat could reach another machine (projects.pathInfo refuses them too). */
const NETWORK = /^\/(?:net|Network|afs|smb|nfs)(?:\/|$)/;

export const findPaths: MentionFinder = (text) =>
  matchAll(text, ABSOLUTE, (m) => {
    // A full stop ends the sentence, not the path.
    const target = m[1]!.replace(/[.]+$/, "");
    return NETWORK.test(target) ? null : { target, length: target.length };
  });

function PathChip({ target, label, exact }: MentionProps) {
  const [info, askAgain] = usePathInfo(target);
  // Best-effort: shown as a chip only once it is known to exist.
  if (!exact && !info?.exists) return <>{label}</>;
  const missing = info?.exists === false;
  const Icon = info?.kind === "dir" ? FolderIcon : FileIcon;
  const reveal = () =>
    void callVerb("projects.reveal", { path: target }).catch((error: unknown) =>
      console.warn("dev-hub: couldn't reveal", errorText(error)),
    );
  return (
    <MentionChip
      icon={Icon}
      label={label ?? target}
      title={<span className="font-mono text-xs break-all">{info?.path ?? target}</span>}
      detail={
        info === undefined
          ? "Looking…"
          : missing
            ? "Doesn't exist on this machine."
            : info
              ? `${KIND_LABEL[info.kind ?? "other"]}${info.size !== null ? `, ${sizeText(info.size)}` : ""}. A click shows it in the file browser.`
              : "Couldn't check this path."
      }
      onOpen={info?.exists ? reveal : undefined}
      openMenuLabel="Show in file browser"
      openLabel={`Reveal ${target} in the file browser`}
      onPeek={askAgain}
      missing={missing}
    />
  );
}

// --- Files in a project -----------------------------------------------------

/**
 * A relative path with a folder and an extension, a line or lines optional:
 * `:42`, `:42:7`, `:10-24` (hyphen or en dash), `:L10-L24` or `#L10-L24` (core's
 * splitLineRange). The suffix is atomic: a malformed one (`:10-24x`, `:1:2:3`) gives
 * no mention at all, not a shorter one.
 */
const RELATIVE =
  /(?<![\w/.~:@+\\-])(?:\.\/)?((?:[\w@.+-]{1,255}\/){1,32}[\w@+-][\w@.+-]{0,254}\.[A-Za-z0-9]{1,10})(?:((?::L?\d+(?:[-–]L?\d+|:\d+)?)|(?:#L\d+(?:[-–]L?\d+)?))(?![\w/\-–:])|(?!:L?\d|#L\d)(?![\w/]))/;

export const findFiles: MentionFinder = (text, scope) =>
  scope.project ? matchAll(text, RELATIVE, (m) => ({ target: `${m[1]}${m[2] ?? ""}` })) : [];

/** A file mention's path and lines: `src/a.ts:L10-L24` → `src/a.ts`, 10 to 24; `:42` is 42 to 42. */
export function fileTarget(target: string): { path: string; range?: LineRange } {
  const { base, range } = splitLineRange(target);
  return range ? { path: base, range } : { path: base };
}

/** The project a mention names (an id or a name) or the chat's own. */
export function projectFor(
  projects: Iterable<Project>,
  named: string | undefined,
  scope: string | undefined,
): Project | undefined {
  const all = [...projects];
  if (named) {
    const lower = named.toLowerCase();
    return all.find((p) => p.id === named) ?? all.find((p) => p.name.toLowerCase() === lower);
  }
  return scope ? all.find((p) => p.id === scope) : undefined;
}

function useProjects(): Iterable<Project> {
  useEffect(() => holdProjects(), []);
  return useItemState(projectsStore).items.values();
}

const join = (root: string, rel: string) =>
  `${root.replace(/[\\/]+$/, "")}/${rel.replace(/^\.\//, "")}`;

/** `a.ts:10–24` for a ranged mention (a link's own text stays), else the target as written. */
const chipLabel = (target: string, path: string, range?: LineRange) =>
  range ? `${path.split("/").at(-1)}:${rangeText(range)}` : target;

function FileChip({ target, params, label, exact, scope }: MentionProps) {
  const project = projectFor(useProjects(), params.project, scope.project);
  const { path, range } = fileTarget(target);
  const editor = useEditor();
  const opening = useOpening({ project: project?.id ?? "", path });
  const chat = useMentionChat();
  const pane = usePaneId();
  const inEditor = editor.state === "ready" && editor.opens === "editor";
  const [info, askAgain] = usePathInfo(project ? join(project.path, path) : null);
  if (!exact && !(info?.exists && info.kind === "file")) return <>{label}</>;
  const missing = !project || info?.exists === false;
  const chip = (
    <MentionChip
      icon={FileIcon}
      label={label == null || label === target ? chipLabel(target, path, range) : label}
      title={<span className="font-mono text-xs break-all">{path}</span>}
      detail={
        !project
          ? params.project
            ? `No project named ${params.project}.`
            : "No project to look in."
          : missing
            ? `Not in ${project.name}.`
            : inEditor
              ? `${project.name}. A click opens it in ${editorNameOf(editor) ?? "your editor"}.`
              : project.name
      }
      facts={[
        ...(range
          ? [
              {
                label: range.from === range.to ? "Line" : "Lines",
                value: rangeText(range),
              },
            ]
          : []),
        ...(info?.size != null ? [{ label: "Size", value: sizeText(info.size) }] : []),
      ]}
      view={project ? fileView(project.id, path, range) : undefined}
      onOpen={
        project
          ? () =>
              void openInEditor({ project: project.id, path, range }, () =>
                openMention(fileView(project.id, path, range), undefined, { chat, pane }),
              )
          : undefined
      }
      openMenuLabel={openInLabel(editor)}
      openMenuIcon={SquarePenIcon}
      busy={opening ? "Opening…" : undefined}
      clickRuns={inEditor ? "onOpen" : "view"}
      openLabel={
        inEditor ? `Open ${target} in ${editorNameOf(editor) ?? "an editor"}` : `Preview ${target}`
      }
      onPeek={askAgain}
      missing={missing}
    />
  );
  // In pick mode a file in a project is picked as its @path, lines of one as a chip (context-picker.md 1).
  return project && !missing ? (
    <span
      {...pickable(
        range
          ? lineOption(project.id, path, range, undefined, project.name)
          : fileOption(project.id, path),
      )}
    >
      {chip}
    </span>
  ) : (
    chip
  );
}

export const projectsMentions: MentionKind[] = [
  { kind: "file", find: findFiles, Chip: FileChip },
  { kind: "path", find: findPaths, Chip: PathChip },
];
