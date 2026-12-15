// The sidebar's one tree (LOCAL-59, docs/specs/sidebar-tree.md), under the
// top area: project → its tickets → their rooms and sessions, and what has no
// ticket under the project. The shell knows no feature: the running features'
// sources give the nodes (core/client/tree.ts merges them), their rows draw
// each kind, and a root's row is the shell's own (its label, its kind's
// badges, the features' root menu entries).
//
// Projects show one at a time (the root's row is the switcher) or all at
// once, the user's choice kept in this browser. Arrow keys, Home and End move
// through every feature's rows; a row's own keys stay with its feature.

import {
  createTreeStore,
  currentRoot,
  isTypingTarget,
  openSettings,
  parseTreeKey,
  projectsMode,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  showTree,
  TREE_ITEM,
  TREE_NODE,
  treeExpansion,
  treeNavKey,
  useBadges,
  useProjectsMode,
  useTreeChildren,
  useTreeExpanded,
  type ShellTree,
  type TreeRow,
  type TreeStore,
} from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  RowMenus,
  Skeleton,
  cn,
  type RowAction,
} from "@dev-hub/core/ui";
import { ChevronRightIcon, ChevronsUpDownIcon, ListTreeIcon, SquareIcon } from "lucide-react";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";

type TreeContext = { store: TreeStore; tree: ShellTree };
const Context = createContext<TreeContext | null>(null);
const useTree = () => useContext(Context)!;

/** The tree of the running features' parts; nothing when none adds to it. */
export function SidebarTree({ tree }: { tree: ShellTree }) {
  const store = useMemo(() => createTreeStore(tree.sources), [tree.sources]);
  useEffect(() => store.start(), [store]);
  const value = useMemo(() => ({ store, tree }), [store, tree]);
  // A feature's row outside the tree (TreeBranch) draws an outside node's children as here.
  const Branch = useMemo(() => branchOf(value), [value]);
  useEffect(() => showTree(store, Branch), [store, Branch]);
  const body = tree.wraps.reduceRight<ReactNode>((inner, Wrap) => <Wrap>{inner}</Wrap>, <Roots />);
  return (
    <Context.Provider value={value}>
      {/* Keys pressed on the rows' own controls bubble here; not an interactive element itself. */}
      <div data-sidebar-tree className="@container flex flex-col gap-2" onKeyDown={onTreeKeyDown}>
        {body}
      </div>
    </Context.Provider>
  );
}

function Roots() {
  const { store } = useTree();
  const roots = useSyncExternalStore(store.subscribe, () => store.getState().roots);
  const loads = useSyncExternalStore(store.subscribe, () => store.getState().loads);
  const { mode, current } = useProjectsMode();
  const loading = loads.some((l) => l.load.state === "loading");
  const errors = loads.flatMap((l) => (l.load.state === "error" ? [{ ...l, load: l.load }] : []));
  const shown = mode === "one" ? currentRoot(roots, current) : null;
  return (
    <>
      {errors.map(({ source, load }) => (
        <div key={source} className="flex items-center gap-2 px-2 text-xs text-status-danger">
          <p role="alert" className="min-w-0 flex-1 truncate" title={load.message}>
            Couldn't load the sidebar: {load.message}
          </p>
          <Button variant="ghost" size="xs" onClick={load.retry}>
            Retry
          </Button>
        </div>
      ))}
      {roots.length === 0 && loading ? (
        <div className="flex flex-col gap-1 px-2 py-1" aria-busy="true" aria-label="Loading">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-6 w-full" />
          ))}
        </div>
      ) : roots.length === 0 && errors.length === 0 ? (
        <div className="flex flex-col items-start gap-1 px-2 py-1">
          <p className="text-sm text-muted-foreground">Work starts in a project.</p>
          <Button
            variant="outline"
            size="xs"
            onClick={() => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD)}
          >
            Add a project folder
          </Button>
        </div>
      ) : shown ? (
        <RootNode key={shown} node={shown} roots={roots} one />
      ) : (
        <div className="flex flex-col gap-2">
          {roots.map((key) => (
            <RootNode key={key} node={key} roots={roots} one={false} />
          ))}
        </div>
      )}
    </>
  );
}

/** A root's label, read from its node. */
function useLabel(node: string): { label: string; detail?: string } {
  const { store } = useTree();
  const found = useSyncExternalStore(store.subscribe, () => store.getState().nodes.get(node));
  return { label: found?.label ?? parseTreeKey(node)?.id ?? node, detail: found?.detail };
}

function RootNode({
  node,
  roots,
  one,
}: {
  node: string;
  roots: readonly string[];
  /** One project at a time: the row is the switcher and always open. */
  one: boolean;
}) {
  const { store, tree } = useTree();
  const ref = parseTreeKey(node)!;
  const { label, detail } = useLabel(node);
  const [saved, setOpen] = useTreeExpanded(node, true);
  const open = one || saved;
  const badges = useBadges(ref.kind);
  const kids = useTreeChildren(store, node);

  const actions = (): RowAction[] => {
    const groups = tree.rootActions
      .filter((a) => a.on === ref.kind)
      .map((a) => a.actions(ref.id))
      .filter((list) => list.length > 0);
    const own: RowAction[] = one
      ? [
          {
            type: "item",
            label: "Show all projects",
            icon: ListTreeIcon,
            onSelect: () => projectsMode.set({ mode: "all" }),
          },
        ]
      : [
          {
            type: "item",
            label: "Show only this project",
            icon: SquareIcon,
            onSelect: () => projectsMode.set({ mode: "one", current: node }),
          },
        ];
    return [...groups, own].flatMap((list, i) =>
      i === 0 ? list : [{ type: "separator" } as const, ...list],
    );
  };

  return (
    <div {...{ [TREE_NODE]: node }} className="flex flex-col">
      <Collapsible open={open} onOpenChange={setOpen}>
        <RowMenus label={`project ${label}`} actions={actions}>
          {one ? (
            <Switcher node={node} roots={roots} label={label} detail={detail} />
          ) : (
            <CollapsibleTrigger asChild>
              <Button
                {...{ [TREE_ITEM]: "" }}
                data-expanded={open}
                variant="ghost"
                size="sm"
                aria-label={open ? `Collapse project ${label}` : `Expand project ${label}`}
                title={detail}
                className="h-6 min-w-0 flex-1 justify-start gap-1 px-1 text-xs font-medium text-muted-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
              >
                <ChevronRightIcon
                  className={cn("shrink-0 transition-transform", open && "rotate-90")}
                />
                <span className="min-w-0 flex-1 truncate text-start">{label}</span>
              </Button>
            </CollapsibleTrigger>
          )}
          {/* Other features' marks and buttons on the project (a board button). */}
          {badges.map((Badge, i) => (
            <Badge key={i} id={ref.id} passive={false} />
          ))}
        </RowMenus>
        <CollapsibleContent>
          {kids.length === 0 ? (
            <p className="py-1 ps-7 pe-2 text-xs text-muted-foreground">Nothing here yet.</p>
          ) : (
            <TreeChildren parent={node} root />
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

/** One project at a time: the project's name, opening the list of projects. */
function Switcher({
  node,
  roots,
  label,
  detail,
}: {
  node: string;
  roots: readonly string[];
  label: string;
  detail?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          {...{ [TREE_ITEM]: "" }}
          // Always open; the tree's keys move through it (the menu opens on Enter or Space).
          data-expanded
          onKeyDown={(event) => {
            const tree = event.currentTarget.closest<HTMLElement>("[data-sidebar-tree]");
            if (tree && navigate(event, tree)) event.preventDefault();
          }}
          variant="ghost"
          size="sm"
          aria-label={`Project ${label}: switch project`}
          title={detail}
          className="h-7 min-w-0 flex-1 justify-start gap-1 px-1.5 text-sm font-medium"
        >
          <span className="min-w-0 flex-1 truncate text-start">{label}</span>
          <ChevronsUpDownIcon className="shrink-0 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuLabel>Projects</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={node}
          onValueChange={(key) => projectsMode.set({ mode: "one", current: key })}
        >
          {roots.map((key) => (
            <ProjectChoice key={key} node={key} />
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => projectsMode.set({ mode: "all" })}>
          <ListTreeIcon />
          Show all projects
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProjectChoice({ node }: { node: string }) {
  const { label } = useLabel(node);
  return <DropdownMenuRadioItem value={node}>{label}</DropdownMenuRadioItem>;
}

/**
 * A node's children's rows, as a list; nested lists are indented with a guide
 * line. Memoised, as each row: a list re-renders only when its own children
 * change, and a row only when its own count does (D13).
 */
const TreeChildren = memo(function TreeChildren({
  parent,
  root = false,
}: {
  parent: string;
  root?: boolean;
}) {
  const { store } = useTree();
  const keys = useTreeChildren(store, parent);
  return (
    <ul className={cn("flex flex-col", !root && "ms-3 border-s ps-1")}>
      {keys.map((key) => (
        <TreeItem key={key} node={key} />
      ))}
    </ul>
  );
});

/** The children of an `outside` node, drawn by a row outside the tree (core's `TreeBranch`). */
function branchOf(value: TreeContext) {
  return function Branch({ node }: { node: string }) {
    return (
      <Context.Provider value={value}>
        <TreeChildren parent={node} />
      </Context.Provider>
    );
  };
}

const TreeItem = memo(function TreeItem({ node }: { node: string }) {
  const { store, tree } = useTree();
  const ref = parseTreeKey(node);
  const count = useTreeChildren(store, node).length;
  const Row = ref ? tree.rows.get(ref.kind) : undefined;
  if (!ref || !Row) return null;
  return (
    <li {...{ [TREE_NODE]: node }}>
      <Row id={ref.id} count={count}>
        {count > 0 ? <TreeChildren parent={node} /> : null}
      </Row>
    </li>
  );
});

// --- Keyboard ------------------------------------------------------------------

const ROW = `[${TREE_ITEM}]`;
const NODE = `[${TREE_NODE}]`;

function rowsIn(container: HTMLElement): { row: TreeRow; button: HTMLElement }[] {
  return [...container.querySelectorAll<HTMLElement>(ROW)].flatMap((button) => {
    const nodeEl = button.closest(NODE);
    const node = nodeEl?.getAttribute(TREE_NODE);
    // Rows inside a closed collapsible aren't rendered; hidden ones are skipped too.
    if (!nodeEl || !node || button.closest("[hidden]")) return [];
    let level = 0;
    for (let el = nodeEl.parentElement?.closest(NODE); el; el = el.parentElement?.closest(NODE)) {
      level++;
    }
    const expanded = button.getAttribute("data-expanded");
    return [
      { row: { node, level, expanded: expanded === null ? null : expanded === "true" }, button },
    ];
  });
}

/** Moves through the rows in `tree` on an arrow, Home or End key; whether it did. */
function navigate(event: KeyboardEvent<HTMLElement>, tree: HTMLElement): boolean {
  if (event.defaultPrevented || isTypingTarget(event.target)) return false;
  if (event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return false;
  const current = (event.target as HTMLElement).closest(NODE)?.getAttribute(TREE_NODE);
  if (!current) return false;
  const rows = rowsIn(tree);
  const action = treeNavKey(
    rows.map((r) => r.row),
    current,
    event.key,
  );
  if (!action) return false;
  if (action.type === "focus") rows.find((r) => r.row.node === action.node)?.button.focus();
  // The root shown alone stays open.
  else if (!(action.type === "collapse" && event.currentTarget.hasAttribute(TREE_ITEM))) {
    treeExpansion.set(action.node, action.type === "expand");
  }
  return true;
}

function onTreeKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (navigate(event, event.currentTarget)) event.preventDefault();
}
