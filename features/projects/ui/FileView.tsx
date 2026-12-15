// A file in a project, read-only (docs/specs/mentions.md 5): what a file
// mention opens in the right pane, and the file beside the tree in FilesView.
// The header names the file, its project and size, with Show in Finder (the
// reveal verb) and Open in <the person's editor>; the file follows,
// highlighted, scrolled to and marking the lines it cites.

import {
  callVerb,
  errorText,
  focusPane,
  openSettings,
  openView,
  pickable,
  revealLabel,
  splitLines,
  useItem,
  type LineRange,
  type PaneId,
  type ViewRef,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  CodeExcerpt,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Skeleton,
  Spinner,
  languageOf,
} from "@dev-hub/core/ui";
import { FolderSearchIcon, FolderTreeIcon, SquarePenIcon } from "lucide-react";
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  FILES_SETTINGS,
  openInEditor,
  openInLabel,
  useEditor,
  useEditorFailure,
  useOpening,
} from "./editor-data.ts";
import { AddBar, selectionItem } from "./AddBar.tsx";
import { askTreeFirst } from "./tree-data.ts";
import { filesView, fileOption, rangeOfParams, rangeText } from "./lines.ts";
import { holdProjects } from "./load.ts";
import { sizeText } from "./mentions.tsx";
import { projectsStore } from "./store.ts";

type Read = {
  path: string;
  absolute: string;
  size: number;
  text: string;
  truncated: boolean;
  binary: boolean;
};

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | ({ state: "ready" } & Read);

/** A chip's file, alone in its pane; Browse files opens it beside the project's tree. */
export function FileView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const { project = "", path = "" } = params;
  return (
    <FileBody params={params} pane={pane} view={{ kind: "projects.file", params }}>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          askTreeFirst();
          openView(filesView(project, path, rangeOfParams(params)), pane);
          // This button goes with the view: focus follows into the next one.
          requestAnimationFrame(() => focusPane(pane));
        }}
      >
        <FolderTreeIcon />
        Browse files
      </Button>
    </FileBody>
  );
}

/** The file the params name, with its heading, actions and Add bar: one part of two views. */
export function FileBody({
  params,
  pane,
  view,
  refreshes = 0,
  children,
}: {
  params: Record<string, string>;
  pane: PaneId;
  /** The view it is shown in, for adding its lines to a chat. */
  view: ViewRef;
  /** Reads the file again when it changes; what is shown stays meanwhile. */
  refreshes?: number;
  /** More actions, before its own. */
  children?: ReactNode;
}) {
  const { project = "", path = "" } = params;
  const range = rangeOfParams(params);
  useEffect(() => holdProjects(), []);
  const name = useItem(projectsStore, project, (p) => p?.name);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const editor = useEditor();
  const opening = useOpening({ project, path });
  const editorFailed = useEditorFailure({ project, path });
  const [reads, setReads] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  // The lines marked, which start as the cited range.
  const [selection, setSelection] = useState<LineRange | null>(range ?? null);

  useEffect(() => {
    let live = true;
    // Read again, the text stays until the new one is here, with its scroll and marked lines.
    setLoad((was) => (was.state === "ready" ? was : { state: "loading" }));
    callVerb<Read>("projects.readFile", { id: project, path }).then(
      (read) => live && setLoad({ state: "ready", ...read }),
      (error: unknown) => live && setLoad({ state: "error", message: errorText(error) }),
    );
    return () => {
      live = false;
    };
  }, [project, path, reads, refreshes]);

  const act = (verb: string, input: object) =>
    callVerb(verb, input).then(
      () => setFailed(null),
      (error: unknown) => setFailed(errorText(error)),
    );

  const count = load.state === "ready" ? splitLines(load.text).length : 0;
  const text = load.state === "ready" ? load.text : "";
  const lines = useMemo(() => splitLines(text), [text]);
  // The lines marked that the file has.
  const marked =
    selection && selection.from <= count
      ? { from: selection.from, to: Math.min(selection.to, count) }
      : null;
  // What pick mode takes for the heading: the marked lines of a ranged view, else the file's @path.
  const picked = useMemo(
    () =>
      range && marked && load.state === "ready" && !load.binary
        ? selectionItem(project, path, lines, marked, name).option
        : fileOption(project, path),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [range?.from, range?.to, marked?.from, marked?.to, project, path, lines, load.state],
  );

  const missing =
    range && range.to > count ? { from: Math.max(range.from, count + 1), to: range.to } : null;
  const note =
    load.state === "ready" && !load.binary && missing
      ? `${load.truncated ? "The part shown has" : "The file has"} ${count} ${count === 1 ? "line" : "lines"}, so ${
          missing.from === missing.to ? "line" : "lines"
        } ${rangeText(missing)} ${missing.from === missing.to ? "isn't" : "aren't"} in it.`
      : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        {/* In pick mode the file's heading stands for it: its @path goes into the message. */}
        <div
          className="-m-1 flex min-w-0 flex-1 basis-60 flex-col rounded-md p-1"
          {...pickable(picked)}
        >
          <h2 className="font-mono text-sm break-words">
            {path.split("/").map((part, i) => (
              <Fragment key={i}>
                {i > 0 && (
                  <>
                    /<wbr />
                  </>
                )}
                {part}
              </Fragment>
            ))}
            {range ? (
              <span className="whitespace-nowrap text-muted-foreground">
                :{rangeText(marked ?? range)}
              </span>
            ) : null}
          </h2>
          <p className="text-xs text-muted-foreground">
            {name ?? "Project"}
            {load.state === "ready" ? ` · ${sizeText(load.size)}` : ""}
            {" · read-only"}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {children}
          <Button
            variant="outline"
            size="sm"
            disabled={load.state !== "ready"}
            onClick={() =>
              load.state === "ready" && act("projects.reveal", { path: load.absolute })
            }
          >
            <FolderSearchIcon />
            {revealLabel()}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={load.state !== "ready" || opening}
            onClick={() => void openInEditor({ project, path, range })}
          >
            {opening ? <Spinner /> : <SquarePenIcon />}
            {openInLabel(editor)}
          </Button>
        </div>
      </header>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {editorFailed && (
        <Alert variant="destructive">
          <AlertTitle>The editor didn't open</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{editorFailed.message}</span>
            <Button variant="outline" size="sm" onClick={() => openSettings(FILES_SETTINGS)}>
              Editor settings
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {failed && (
        <Alert variant="destructive">
          <AlertTitle>That didn't work</AlertTitle>
          <AlertDescription>{failed}</AlertDescription>
        </Alert>
      )}
      {load.state === "loading" ? (
        <Skeleton className="h-40 w-full" />
      ) : load.state === "error" ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Can't show this file</EmptyTitle>
            <EmptyDescription>{load.message}</EmptyDescription>
          </EmptyHeader>
          <Button variant="outline" size="sm" onClick={() => setReads((n) => n + 1)}>
            Retry
          </Button>
        </Empty>
      ) : load.binary ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>A binary file</EmptyTitle>
            <EmptyDescription>
              It has no text to preview. Show it in the file browser instead.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <CodeExcerpt
            text={load.text}
            language={languageOf(path) ?? ""}
            range={range}
            selection={marked}
            onSelect={setSelection}
          />
          <AddBar
            project={project}
            projectName={name}
            path={path}
            lines={lines}
            selection={marked}
            cited={
              range && marked ? { from: range.from, to: Math.min(range.to, count) } : undefined
            }
            onSelect={setSelection}
            view={view}
            pane={pane}
          />
          {load.truncated && (
            <p className="text-xs text-muted-foreground">
              Only the start of the file is shown (256 KB of {sizeText(load.size)}).
            </p>
          )}
        </>
      )}
    </div>
  );
}
