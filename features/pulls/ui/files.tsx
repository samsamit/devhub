// The Files changed sub-tab (docs/specs/ticket-page.md 7): the PR's files from
// pulls.pullRequestFiles, a file tree (beside the diffs on a wide pane, above them on a
// narrow one: core's FileTree) that jumps to a file, unified or split diffs (core's PatchView,
// its code coloured by the file's language), each file folding, and the review threads under
// the lines they are on (outdated ones at the file's top). A file's diff renders once it
// comes near the view, so a big PR stays smooth. The page's one scroller moves the diffs.

import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  FileTreeFile,
  FileTreeFolder,
  FileTreeList,
  FileTreeSplit,
  PatchView,
  Skeleton,
  parsePatch,
  ToggleGroup,
  ToggleGroupItem,
  cn,
  languageOf,
  type Below,
} from "@dev-hub/core/ui";
import { createFileTreeStore } from "@dev-hub/core/client";
import { ChevronRightIcon } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PrDetail, PrFile, ReviewThread } from "../detail-types.ts";
import { Thread } from "./conversation.tsx";
import { usePrFiles } from "./detail-data.ts";
import { COLUMN, WIDE_COLUMN } from "./parts.tsx";
import { marksOf, ProposedMark, stillThere, type Mark } from "./proposed.tsx";
import type { Proposal } from "../proposal-contract.ts";

/** The tree's width and collapse, one choice for every PR (T-75). */
export const fileTree = createFileTreeStore("dev-hub.pulls.fileTree");

/** Where the tree sticks: under PrView's sub-tab bar (38px) with a gap, as the diffs' `scroll-mt-12`. */
const STUCK_AT = 48;

/** The diff layout the person picked last, kept while dev-hub is open. */
let lastMode: "unified" | "split" = "unified";

const STATUS: Record<PrFile["status"], { label: string; tone: string }> = {
  added: { label: "Added", tone: "text-status-success" },
  removed: { label: "Deleted", tone: "text-status-danger" },
  modified: { label: "Modified", tone: "text-muted-foreground" },
  renamed: { label: "Renamed", tone: "text-status-info" },
  copied: { label: "Copied", tone: "text-status-info" },
  changed: { label: "Changed", tone: "text-muted-foreground" },
  unchanged: { label: "Unchanged", tone: "text-muted-foreground" },
};

/** An id for a file's section, by its place in the list, for the tree to jump to. */
const anchor = (number: number, index: number) => `pr-${number}-file-${index}`;

export function FilesChanged({
  detail,
  refreshed,
  focus,
  proposals,
  onProposal,
}: {
  detail: PrDetail;
  refreshed: number;
  /** The PR's proposals: the waiting ones mark the lines they comment on. */
  proposals: readonly Proposal[];
  /** Opens a proposal's card. */
  onProposal: (id: string) => void;
  /** A file to scroll to once the files are in (a link's `file`). */
  focus?: string;
}) {
  const { pr } = detail;
  const state = usePrFiles(pr.repo, pr.number);
  const [mode, setMode] = useState(lastMode);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const threads = useMemo(() => byPath(detail.threads), [detail.threads]);
  const marks = useMemo(() => marksOf(proposals), [proposals]);
  const fold = useCallback(
    (path: string, open: boolean) =>
      setFolded((prev) => {
        if (prev.has(path) === !open) return prev;
        const next = new Set(prev);
        if (open) next.delete(path);
        else next.add(path);
        return next;
      }),
    [],
  );
  // The header's Refresh reads the files again too.
  const { refresh } = state;
  const first = useRef(refreshed);
  useEffect(() => {
    if (refreshed !== first.current) refresh();
  }, [refreshed, refresh]);
  // A link to a file (`tab=files&file=`) opens the tab scrolled to it, once, when the files arrive.
  const scrolled = useRef<string | null>(null);
  const shownFiles = state.state === "ready" ? state.value.files : null;
  useEffect(() => {
    if (!focus || !shownFiles || scrolled.current === focus) return;
    const at = shownFiles.findIndex((f) => f.path === focus);
    if (at < 0) return;
    scrolled.current = focus;
    requestAnimationFrame(() =>
      document.getElementById(anchor(pr.number, at))?.scrollIntoView({ block: "start" }),
    );
  }, [focus, shownFiles, pr.number]);
  if (state.state === "loading") {
    return (
      <div className={cn(WIDE_COLUMN, "flex flex-col gap-2 px-4 py-4")} aria-busy>
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  if (state.state === "error") {
    return (
      <div className={cn(COLUMN, "flex flex-col items-start gap-2 px-4 py-4 text-sm")}>
        <p className="text-status-danger">The files didn't load: {state.message}</p>
        <Button variant="outline" size="sm" onClick={state.refresh}>
          Retry
        </Button>
      </div>
    );
  }
  const { files, capped } = state.value;
  if (files.length === 0) {
    return (
      <p className={cn(COLUMN, "px-4 py-4 text-sm text-muted-foreground")}>No files changed.</p>
    );
  }
  const add = files.reduce((n, f) => n + f.additions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  const index = new Map(files.map((f, i) => [f.path, i]));
  // Threads on files the list doesn't hold (past the 300, or the files read is older).
  const elsewhere = detail.threads.filter((t) => !index.has(t.path));
  const marksElsewhere = [...marks].flatMap(([path, at]) => (index.has(path) ? [] : at));
  /** The tree's jump: the file opens, then comes into view. */
  const jump = (path: string) => {
    fold(path, true);
    requestAnimationFrame(() =>
      document
        .getElementById(anchor(pr.number, index.get(path) ?? -1))
        ?.scrollIntoView({ block: "start" }),
    );
  };
  return (
    <div className={cn(WIDE_COLUMN, "flex min-w-0 flex-col gap-3 px-4 py-3")}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        <span className="text-muted-foreground tabular-nums">
          {files.length} file{files.length === 1 ? "" : "s"}
          {capped && " (the first 300)"} · <span className="text-status-success">+{add}</span>{" "}
          <span className="text-status-danger">−{del}</span>
        </span>
        {state.error && <span className="text-status-danger">{state.error}</span>}
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={mode}
          onValueChange={(v) => {
            if (v !== "unified" && v !== "split") return;
            lastMode = v;
            setMode(v);
          }}
          aria-label="Diff layout"
          className="ms-auto"
        >
          <ToggleGroupItem value="unified">Unified</ToggleGroupItem>
          <ToggleGroupItem value="split">Split</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <FileTreeSplit
        store={fileTree}
        page={{ top: STUCK_AT }}
        count={files.length}
        tree={<FileTree files={files} threads={threads} jump={jump} />}
      >
        <div className="flex min-w-0 flex-col gap-3">
          <ol className="flex min-w-0 flex-col gap-3">
            {files.map((f, i) => (
              <li key={f.path} id={anchor(pr.number, i)} className="min-w-0 scroll-mt-12">
                <FileDiff
                  file={f}
                  mode={mode}
                  threads={threads.get(f.path) ?? NO_THREADS}
                  marks={marks.get(f.path) ?? NO_MARKS}
                  onProposal={onProposal}
                  open={!folded.has(f.path)}
                  onOpenChange={fold}
                />
              </li>
            ))}
          </ol>
          {marksElsewhere.length > 0 && (
            <section aria-label="Proposed on other files" className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">Proposed on files not listed here:</p>
              {marksElsewhere.map((m) => (
                <ProposedMark key={m.key} mark={m} onOpen={onProposal} file />
              ))}
            </section>
          )}
          {elsewhere.length > 0 && (
            <section aria-label="Threads on other files" className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">
                Review threads on files not listed here:
              </p>
              {elsewhere.map((t) => (
                <Thread key={t.id} thread={t} />
              ))}
            </section>
          )}
        </div>
      </FileTreeSplit>
    </div>
  );
}

function byPath(threads: readonly ReviewThread[]): Map<string, ReviewThread[]> {
  const map = new Map<string, ReviewThread[]>();
  for (const t of threads) map.set(t.path, [...(map.get(t.path) ?? []), t]);
  return map;
}

// ---- The tree ------------------------------------------------------------------

type Folder = { name: string; path: string; folders: Folder[]; files: PrFile[] };

/** The files as folders, a folder with one folder and no files joined to it (`src/routes`). */
export function treeOf(files: readonly PrFile[]): Folder {
  const root: Folder = { name: "", path: "", folders: [], files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let at = root;
    for (const part of parts.slice(0, -1)) {
      const path = at.path ? `${at.path}/${part}` : part;
      let next = at.folders.find((d) => d.name === part);
      if (!next) at.folders.push((next = { name: part, path, folders: [], files: [] }));
      at = next;
    }
    at.files.push(f);
  }
  const join = (d: Folder): Folder => {
    let folder = { ...d, folders: d.folders.map(join) };
    while (folder.files.length === 0 && folder.folders.length === 1 && folder.name) {
      const only = folder.folders[0]!;
      folder = { ...only, name: `${folder.name}/${only.name}` };
    }
    return folder;
  };
  return join(root);
}

function FileTree(props: {
  files: readonly PrFile[];
  threads: Map<string, ReviewThread[]>;
  jump: (path: string) => void;
}) {
  const root = useMemo(() => treeOf(props.files), [props.files]);
  return <TreeLevel folder={root} depth={0} {...props} />;
}

function TreeLevel(props: {
  folder: Folder;
  depth: number;
  threads: Map<string, ReviewThread[]>;
  jump: (path: string) => void;
}) {
  const { folder, depth, threads, jump } = props;
  return (
    <FileTreeList>
      {folder.folders.map((d) => (
        <FileTreeFolder key={d.path} name={d.name} path={d.path} depth={depth} defaultOpen>
          <TreeLevel {...props} folder={d} depth={depth + 1} />
        </FileTreeFolder>
      ))}
      {folder.files.map((f) => {
        const open = (threads.get(f.path) ?? []).filter((t) => !t.resolved).length;
        return (
          <FileTreeFile
            key={f.path}
            name={f.path.split("/").at(-1)!}
            title={`${f.path}\n${STATUS[f.status].label} · +${f.additions} −${f.deletions}`}
            depth={depth}
            tone={STATUS[f.status].tone}
            trailing={
              open > 0 && (
                <span className="shrink-0 text-status-waiting tabular-nums" title="Open threads">
                  {open}
                </span>
              )
            }
            onSelect={() => jump(f.path)}
          />
        );
      })}
    </FileTreeList>
  );
}

// ---- One file ------------------------------------------------------------------

const NO_MARKS: Mark[] = [];
const NO_THREADS: ReviewThread[] = [];

const FileDiff = memo(function FileDiff(props: {
  file: PrFile;
  mode: "unified" | "split";
  threads: ReviewThread[];
  marks: Mark[];
  onProposal: (id: string) => void;
  open: boolean;
  onOpenChange: (path: string, open: boolean) => void;
}) {
  const { file, mode, threads, marks, onProposal } = props;
  // A thread no line here holds (outdated, a file without a patch, a newer diff than this
  // read) shows at the file's top, so none is lost.
  const shown = useMemo(() => linesOf(file.patch), [file.patch]);
  const outdated = threads.filter((t) => t.line === null || !shown.has(`${t.side}:${t.line}`));
  // A mark goes on its line only while the line reads as it did when it was proposed.
  const placed = useMemo(() => marks.filter((m) => stillThere(m, file)), [marks, file]);
  const moved = marks.filter((m) => !placed.includes(m));
  const below = useMemo<Below>(() => {
    const at = new Map<string, ReviewThread[]>();
    for (const t of threads) {
      if (t.line === null) continue;
      const k = `${t.side}:${t.line}`;
      at.set(k, [...(at.get(k) ?? []), t]);
    }
    const Below = (side: "left" | "right", line: number): ReactNode => {
      const here = at.get(`${side}:${line}`);
      const proposed = placed.filter((m) => m.comment.side === side && m.comment.line === line);
      if (!here && proposed.length === 0) return null;
      return [
        ...(here ?? []).map((t) => <Thread key={t.id} thread={t} hunk={false} />),
        ...proposed.map((m) => <ProposedMark key={m.key} mark={m} onOpen={onProposal} />),
      ];
    };
    return Below;
  }, [threads, placed, onProposal]);
  const status = STATUS[file.status];
  const lines = file.patch ? file.patch.split("\n").length : 0;
  return (
    <Collapsible
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(file.path, open)}
      asChild
    >
      <article aria-label={file.path} className="min-w-0 overflow-hidden rounded-lg border">
        <header className="flex min-w-0 items-center gap-2 bg-muted/40 px-1.5 py-1 text-xs">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="group"
              aria-label={`Fold ${file.path}`}
            >
              <ChevronRightIcon className="transition-transform group-aria-expanded:rotate-90" />
            </Button>
          </CollapsibleTrigger>
          <span className="min-w-0 flex-1 font-mono break-all">
            {file.previousPath && (
              <span className="text-muted-foreground">{file.previousPath} → </span>
            )}
            {file.path}
          </span>
          <span className={cn("shrink-0", status.tone)}>{status.label}</span>
          <span className="shrink-0 tabular-nums">
            <span className="text-status-success">+{file.additions}</span>{" "}
            <span className="text-status-danger">−{file.deletions}</span>
          </span>
        </header>
        <CollapsibleContent className="border-t">
          {outdated.length > 0 && (
            <div className="flex flex-col gap-2 border-b px-2 py-2">
              <p className="text-xs text-muted-foreground">On lines this diff doesn't show:</p>
              {outdated.map((t) => (
                <Thread key={t.id} thread={t} />
              ))}
            </div>
          )}
          {moved.length > 0 && (
            <div className="flex flex-col gap-2 border-b px-2 py-2">
              <p className="text-xs text-muted-foreground">
                Proposed on code that changed since or that this diff doesn't show:
              </p>
              {moved.map((m) => (
                <ProposedMark key={m.key} mark={m} onOpen={onProposal} />
              ))}
            </div>
          )}
          {file.patch === null ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">
              {file.status === "removed" && file.deletions === 0
                ? "A binary file, deleted."
                : "Not shown: a binary file, or too large a diff for GitHub to give."}
            </p>
          ) : (
            <WhenNear lines={lines}>
              <PatchView
                patch={file.patch}
                mode={mode}
                below={below}
                label={`Changes to ${file.path}`}
                language={languageOf(file.path)}
              />
            </WhenNear>
          )}
        </CollapsibleContent>
      </article>
    </Collapsible>
  );
});

/**
 * Renders its children once they come within a screen of the view, and keeps them; until
 * then a block as tall as the lines will be, so the page's length and the tree's jumps hold.
 */
/** The `side:line` keys a patch shows (left: old lines, right: new lines). */
function linesOf(patch: string | null): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const l of patch ? parsePatch(patch) : []) {
    if (l.kind === "del" || l.kind === "context") keys.add(`left:${l.old}`);
    if (l.kind === "add" || l.kind === "context") keys.add(`right:${l.new}`);
  }
  return keys;
}

function WhenNear({ lines, children }: { lines: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !ref.current) return;
    // Near means within a screen of the page's scroller, not of the window, which the
    // scroller clips (a margin on the window's box wouldn't reach past it).
    const root = ref.current.closest<HTMLElement>("[data-page-scroller]");
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { root, rootMargin: "100% 0px" },
    );
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, [near]);
  if (near) return <>{children}</>;
  return <div ref={ref} style={{ height: `${lines * 1.25}rem` }} aria-busy />;
}
