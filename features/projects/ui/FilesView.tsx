// A project's files (docs/specs/file-view.md 6): its tree beside the file chosen, made of the same
// parts as a PR's Files changed (core's FileTree, the code view and its Add bar). Read-only. Each
// file chosen is an entry in the pane's history; the view stays mounted from file to file (its
// `key` in index.tsx), so the tree keeps its scroll and focus. Typing in the filter lists
// matching files in place of the tree.

import {
  callVerb,
  createFileTreeStore,
  errorText,
  focusPane,
  openView,
  useItem,
  type PaneId,
} from "@dev-hub/core/client";
import {
  Button,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FileTreeFile,
  FileTreeFolder,
  FileTreeList,
  FileTreeSplit,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  Skeleton,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@dev-hub/core/ui";
import { FileSymlinkIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import type { ProjectFile } from "../files.ts";
import { FileBody } from "./FileView.tsx";
import { filesView } from "./lines.ts";
import { holdProjects } from "./load.ts";
import { projectsStore } from "./store.ts";
import {
  loadFolder,
  refreshTree,
  revealInTree,
  setFolderOpen,
  takeTreeFirst,
  useFolder,
} from "./tree-data.ts";

/** The tree's width and collapse, one choice for every project. */
const treeStore = createFileTreeStore("dev-hub.projects.fileTree");

const FILTER_LIMIT = 200;
const FILTER_WAIT_MS = 120;

export function FilesView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const { project = "", path } = params;
  useEffect(() => holdProjects(), []);
  const name = useItem(projectsStore, project, (p) => p?.name);
  // What a narrow pane shows: the file once there is one.
  const [treeSide, setTreeSide] = useState(() => takeTreeFirst() || !path);
  const [query, setQuery] = useState("");
  const [reads, setReads] = useState(0);
  const side = useRef<HTMLDivElement>(null);
  const filter = query.trim();
  const found = useMatches(project, filter, reads);
  /** The query Enter was pressed on before its answer came. */
  const entered = useRef("");

  useEffect(() => void refreshTree(project), [project]);
  useEffect(() => {
    if (path) revealInTree(project, path);
  }, [project, path]);

  const choose = (next: string) => {
    openView(filesView(project, next), pane);
    entered.current = "";
    setTreeSide(false);
    // Where one side shows at a time the row just went out of sight: focus goes to the file.
    requestAnimationFrame(() => {
      if (side.current?.closest("[hidden]")) focusPane(pane);
    });
  };
  // Whatever else was opened since answers it too, a step in the pane's history included.
  useEffect(() => void (entered.current = ""), [path]);
  const openBest = useEffectEvent(() => {
    if (found.state === "error") entered.current = "";
    if (found.state !== "ready" || found.query !== entered.current) return;
    entered.current = "";
    if (found.files[0]) choose(found.files[0]);
  });
  useEffect(() => openBest(), [found]);
  const clear = () => {
    entered.current = "";
    setQuery("");
  };
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void refreshTree(project, true).finally(() => setRefreshing(false));
    setReads((n) => n + 1);
  };
  const collapsed = useSyncExternalStore(treeStore.subscribe, treeStore.get).collapsed;
  return (
    <div className="flex h-full min-h-0 flex-col p-2">
      <FileTreeSplit
        store={treeStore}
        narrow={{ tree: treeSide || !path, onChange: path ? setTreeSide : undefined }}
        title={name}
        toolbar={
          <div className="flex items-center gap-1">
            <InputGroup className="h-7 min-w-0 flex-1">
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                value={query}
                placeholder="Find a file"
                aria-label="Find a file by name"
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => {
                  entered.current = "";
                  setQuery(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && filter && !e.nativeEvent.isComposing) {
                    entered.current = filter;
                    openBest();
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    side.current?.querySelector<HTMLElement>("ul button")?.focus();
                  }
                  if (e.key !== "Escape" || query === "") return;
                  e.stopPropagation();
                  clear();
                }}
              />
              {query && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    size="icon-xs"
                    aria-label="Clear the search"
                    onClick={(e) => {
                      focusNear(e.currentTarget);
                      clear();
                    }}
                  >
                    <XIcon />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Refresh the files"
                  aria-busy={refreshing}
                  onClick={refresh}
                >
                  {refreshing ? <Spinner /> : <RefreshCwIcon />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>Refresh the files</TooltipContent>
            </Tooltip>
          </div>
        }
        tree={
          <div ref={side}>
            {filter ? (
              <Matches
                found={found}
                current={path}
                choose={choose}
                retry={() => setReads((n) => n + 1)}
              />
            ) : (
              <Folder project={project} path="" depth={0} current={path} choose={choose} />
            )}
          </div>
        }
      >
        {/* Two regions scroll here: this is the view's main one (web's focus.ts). */}
        <div data-main-region className="flex min-h-0 flex-1 flex-col">
          {path ? (
            <FileBody
              // Another file, or other lines of it, starts afresh: no lines stay marked.
              key={JSON.stringify(params)}
              params={params}
              pane={pane}
              view={{ kind: "projects.files", params }}
              refreshes={reads}
            />
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>{name ?? "Files"}</EmptyTitle>
                <EmptyDescription>Pick a file in the tree to read it here.</EmptyDescription>
              </EmptyHeader>
              {collapsed && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => treeStore.change({ collapsed: false })}
                >
                  Show the file tree
                </Button>
              )}
            </Empty>
          )}
        </div>
      </FileTreeSplit>
    </div>
  );
}

type Rows = {
  project: string;
  depth: number;
  current: string | undefined;
  choose: (path: string) => void;
};

/** A line in the tree that is no file: a note, at its folder's depth. */
const note = (depth: number) => ({ paddingInlineStart: `${1.5 + depth * 0.75}rem` });

/**
 * Moves focus off a button that is about to go: to the row of the folder it is in, else to the
 * filter field.
 */
function focusNear(button: HTMLElement) {
  const row = button.closest("li")?.querySelector<HTMLElement>("button");
  (row ?? button.closest("nav")?.querySelector<HTMLElement>("input"))?.focus();
}

function Failure({
  message,
  retry,
  ...box
}: {
  message: string;
  retry: () => void;
  style?: CSSProperties;
}) {
  return (
    <div className="flex flex-col items-start gap-1 px-2 py-1" role="alert" {...box}>
      <p className="text-status-danger">{message}</p>
      <Button
        variant="outline"
        size="xs"
        onClick={(e) => {
          focusNear(e.currentTarget);
          retry();
        }}
      >
        Retry
      </Button>
    </div>
  );
}

/** What one folder holds, under its row. */
function Folder({ path, ...rows }: Rows & { path: string }) {
  const { project, depth, current, choose } = rows;
  const node = useFolder(project, path);
  const failure = node.error && (
    <Failure
      message={node.error}
      retry={() => void loadFolder(project, path)}
      style={note(depth)}
    />
  );
  if (failure && !node.entries) return failure;
  if (!node.entries) {
    return (
      <div className="flex flex-col gap-2 py-1.5 pe-3" style={note(depth)} aria-busy>
        <Skeleton className="h-3 w-3/4" />
        <Skeleton className="h-3 w-1/2" />
        <Skeleton className="h-3 w-2/3" />
      </div>
    );
  }
  if (node.entries.length === 0 && !failure) {
    return (
      <p className="py-1 text-muted-foreground" style={note(depth)}>
        {path === "" ? "No files in this project." : "No files to show in this folder."}
      </p>
    );
  }
  return (
    <>
      {failure}
      <FileTreeList>
        {node.entries.map((e) =>
          e.kind === "dir" ? (
            <Subfolder key={e.path} {...rows} name={e.name} path={e.path} />
          ) : (
            <FileTreeFile
              key={e.path}
              name={e.name}
              title={
                e.kind === "link"
                  ? `${e.path}\nA link to a folder or out of the project: not followed`
                  : e.path
              }
              depth={depth}
              icon={e.kind === "link" ? FileSymlinkIcon : undefined}
              disabled={e.kind === "link"}
              trailing={e.kind === "link" && <span>not followed</span>}
              current={e.path === current}
              onSelect={() => choose(e.path)}
            />
          ),
        )}
        {node.truncated && (
          <li className="py-1 pe-2 text-muted-foreground" style={note(depth)}>
            Only the first {node.entries.length} are shown. Find the rest by name.
          </li>
        )}
      </FileTreeList>
    </>
  );
}

function Subfolder({ name, path, ...rows }: Rows & { name: string; path: string }) {
  const { open } = useFolder(rows.project, path);
  return (
    <FileTreeFolder
      name={name}
      path={path}
      depth={rows.depth}
      open={open}
      onOpenChange={(next) => setFolderOpen(rows.project, path, next)}
    >
      <Folder {...rows} path={path} depth={rows.depth + 1} />
    </FileTreeFolder>
  );
}

type Found =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; query: string; files: string[]; more: boolean; cut: boolean };

/**
 * The files whose name or path matches, best first, read a moment after the last key. What was
 * found stays while the next answer is on its way.
 */
function useMatches(project: string, query: string, reads: number): Found {
  const [found, setFound] = useState<Found>({ state: "loading" });
  useEffect(() => {
    if (!query) return setFound({ state: "loading" });
    let live = true;
    const wait = setTimeout(() => {
      callVerb<{ files: ProjectFile[]; truncated: boolean }>("projects.files", {
        id: project,
        query,
        limit: FILTER_LIMIT,
      }).then(
        ({ files, truncated }) =>
          live &&
          setFound({
            state: "ready",
            query,
            files: files.filter((f) => f.kind === "file").map((f) => f.path),
            more: files.length === FILTER_LIMIT,
            cut: truncated,
          }),
        (error: unknown) => live && setFound({ state: "error", message: errorText(error) }),
      );
    }, FILTER_WAIT_MS);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [project, query, reads]);
  return found;
}

/** What the filter found, in place of the tree. */
function Matches({
  found,
  current,
  choose,
  retry,
}: {
  found: Found;
  current: string | undefined;
  choose: (path: string) => void;
  retry: () => void;
}) {
  if (found.state === "error") return <Failure message={found.message} retry={retry} />;
  if (found.state === "loading") return <Skeleton aria-busy className="m-2 h-3 w-2/3" />;
  const { files, more, cut } = found;
  return (
    <>
      <p className="px-2 py-1 text-muted-foreground" role="status">
        {files.length === 0
          ? "No file matches."
          : more
            ? "The best matches. Type more to narrow them."
            : `${files.length} ${files.length === 1 ? "file" : "files"}`}
        {cut && " The project is too big to search whole: some files aren't looked at."}
      </p>
      <FileTreeList>
        {files.map((path) => {
          const at = path.lastIndexOf("/");
          return (
            <FileTreeFile
              key={path}
              name={path.slice(at + 1)}
              title={path}
              depth={0}
              current={path === current}
              trailing={
                at > 0 && (
                  // Cut at its start: the folder's end tells two files of one name apart.
                  <span
                    dir="rtl"
                    className={cn(
                      "max-w-1/2 min-w-0 truncate group-hover/button:text-foreground",
                      path !== current && "text-muted-foreground",
                    )}
                  >
                    <bdi dir="ltr">{path.slice(0, at)}</bdi>
                  </span>
                )
              }
              onSelect={() => choose(path)}
            />
          );
        })}
      </FileTreeList>
    </>
  );
}
