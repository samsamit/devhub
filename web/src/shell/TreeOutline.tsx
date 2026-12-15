// The outline of the tree editor: the lines (tree items with their tone,
// name, chips and rules in words), each with its two menus, and the toolbar's
// Add. What the editor does lives in TreeEditor.tsx; this draws it.

import { useDraggable, useDroppable } from "@dnd-kit/core";
import type { Condition, Subject, TreeKind } from "@dev-hub/core/client";
import {
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@dev-hub/core/ui";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  EllipsisIcon,
  GripVerticalIcon,
  PlusIcon,
} from "lucide-react";
import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import { asList, OffersContext, SWATCH, title } from "./inputs.tsx";
import {
  fieldsOf,
  isBranch,
  kidsOf,
  labelOf,
  nameOf,
  pathKey,
  rulesKeyOf,
  samePath,
  startsWith,
  type Node,
  type Path,
  type TreeEditorProblem,
} from "./tree-edit.ts";
import type { Drop } from "./tree-drag.ts";
import { rulesText } from "./layout-board.ts";

export type Act = {
  key: string;
  label: string;
  /** Why it can't be done now; null when it can. */
  reason?: string | null;
  run?: () => void;
  /** Several things to add: a submenu (one: the item itself). */
  subs?: { label: string; run: () => void }[];
  /** A line apart from the ones above it. */
  apart?: boolean;
  danger?: boolean;
};

export type Editor = {
  /** The schema field holding the tree: its picks are `<field>.<nodeField>`. */
  field: string;
  kind: TreeKind;
  roots: Node[];
  subjects: Subject[];
  labels: Record<string, string>;
  problem: TreeEditorProblem | null;
  selected: Path | null;
  /** The folded groups, by path key. */
  collapsed: Set<string>;
  /** The one line Tab reaches: the picked one, or the nearest drawn one above it. */
  tabPath: Path;
  uid: string;
  select: (path: Path) => void;
  toggle: (path: Path) => void;
  actions: (path: Path) => Act[];
  drop: Drop | null;
  dragging: Path | null;
  focusAfterMenu: React.MutableRefObject<boolean>;
};

export const EditorContext = createContext<Editor | null>(null);
export const useEditor = () => useContext(EditorContext)!;

// ---- The outline --------------------------------------------------------------------------

export function Lines(props: { nodes: Node[]; parent: Path; level: number }) {
  const { nodes, parent, level } = props;
  return (
    <>
      {nodes.map((node, i) => (
        <Line
          key={i}
          node={node}
          path={[...parent, i]}
          level={level}
          size={nodes.length}
          index={i}
        />
      ))}
    </>
  );
}

function Line(props: { node: Node; path: Path; level: number; size: number; index: number }) {
  const { node, path, level, size, index } = props;
  const ed = useEditor();
  const { kind } = ed;
  const id = pathKey(path);
  const group = isBranch(node);
  const open = group && !ed.collapsed.has(id);
  const name = labelOf(kind, node);
  const selected = ed.selected !== null && samePath(ed.selected, path);
  const drag = useDraggable({ id, data: { path } });
  const dropZone = useDroppable({ id, data: { path } });
  const problem = ed.problem?.path ?? null;
  const own = problem !== null && samePath(problem, path);
  const inside = problem !== null && !own && startsWith(problem, path) && !open;
  const tabbable = samePath(ed.tabPath, path);
  const sumId = `${ed.uid}-s-${id}`;
  const probId = `${ed.uid}-p-${id}`;
  const dropHere = ed.drop && samePath(ed.drop.path, path) && ed.dragging !== null;
  const tone = Object.entries(fieldsOf(kind, node)).find(([, f]) => f.kind === "tone");
  const acts = ed.actions(path);

  const onKeyDown = (e: React.KeyboardEvent<HTMLLIElement>) => {
    // Keys meant for the handle, the menu or an input stay theirs.
    if (e.target !== e.currentTarget) return;
    const items = [
      ...(e.currentTarget
        .closest("[role=tree]")
        ?.querySelectorAll<HTMLElement>("[role=treeitem]") ?? []),
    ];
    const at = items.indexOf(e.currentTarget);
    const go = (el: HTMLElement | undefined) => {
      if (!el) return;
      e.preventDefault();
      el.focus();
    };
    if (e.key === "ArrowDown") go(items[at + 1]);
    else if (e.key === "ArrowUp") go(items[at - 1]);
    else if (e.key === "Home") go(items[0]);
    else if (e.key === "End") go(items[items.length - 1]);
    else if (e.key === "ArrowRight" && group) {
      e.preventDefault();
      if (!open) ed.toggle(path);
      else go(items[at + 1]);
    } else if (e.key === "ArrowLeft") {
      if (open) {
        e.preventDefault();
        ed.toggle(path);
      } else if (path.length > 1)
        go(items.find((el) => el.dataset.treePath === pathKey(path.slice(0, -1))));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      ed.select(path);
    }
  };

  return (
    <li
      role="treeitem"
      aria-label={name}
      aria-level={level}
      aria-setsize={size}
      aria-posinset={index + 1}
      aria-expanded={group ? open : undefined}
      aria-selected={selected}
      aria-describedby={own ? `${sumId} ${probId}` : sumId}
      tabIndex={tabbable ? 0 : -1}
      data-tree-path={id}
      className="group/line relative flex flex-col gap-0.5 rounded-md outline-none"
      onKeyDown={onKeyDown}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={(el) => {
              dropZone.setNodeRef(el);
              drag.setNodeRef(el);
            }}
            className={cn(
              "flex min-w-0 items-center gap-1.5 rounded-md border bg-card py-1 pr-1 pl-1 text-sm group-focus-visible/line:ring-2 group-focus-visible/line:ring-ring",
              selected && "border-ring bg-accent",
              (own || inside) && "border-status-danger",
              drag.isDragging && "opacity-50",
            )}
            style={{ marginLeft: (level - 1) * 16 }}
            // The tree item beside it is the control (keys); a click on the line picks it too.
            role="presentation"
            data-tree-row=""
            onClick={() => ed.select(path)}
          >
            <button
              ref={drag.setActivatorNodeRef}
              type="button"
              aria-label={`Drag ${name}`}
              title="Drag to move"
              className="flex size-6 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-accent active:cursor-grabbing"
              onClick={(e) => e.stopPropagation()}
              {...drag.listeners}
              {...drag.attributes}
              // The line is the tree item; the handle is a button inside it.
              role="button"
              tabIndex={tabbable ? 0 : -1}
            >
              <GripVerticalIcon className="size-4" />
            </button>
            {group ? (
              <button
                type="button"
                aria-label={`${open ? "Collapse" : "Expand"} ${name}`}
                className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent"
                tabIndex={tabbable ? 0 : -1}
                onClick={(e) => {
                  e.stopPropagation();
                  ed.toggle(path);
                }}
              >
                {open ? (
                  <ChevronDownIcon className="size-4" />
                ) : (
                  <ChevronRightIcon className="size-4" />
                )}
              </button>
            ) : (
              <span aria-hidden className="size-5 shrink-0" />
            )}
            {tone && (
              <span
                aria-hidden
                className={cn(
                  "size-2.5 shrink-0 rounded-full",
                  SWATCH[(node[tone[0]] as keyof typeof SWATCH) ?? ""] ?? SWATCH[""],
                )}
              />
            )}
            <span
              className={cn(
                "min-w-0 shrink truncate font-medium",
                nameOf(kind, node) === "" && "font-normal text-muted-foreground italic",
              )}
              title={name}
            >
              {name}
            </span>
            <Summary node={node} id={sumId} />
            {(own || inside) && (
              <CircleAlertIcon
                role="img"
                aria-label={own ? "Has a problem" : "Holds a problem"}
                className="size-4 shrink-0 text-status-danger"
              />
            )}
            {own && (
              <span id={probId} className="sr-only">
                {ed.problem?.text}
              </span>
            )}
            <RowMenu acts={acts} name={name} tabbable={tabbable} />
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent
          onCloseAutoFocus={(e) => {
            if (ed.focusAfterMenu.current) {
              e.preventDefault();
              ed.focusAfterMenu.current = false;
            }
          }}
        >
          <Acts parts={CONTEXT} acts={acts} />
        </ContextMenuContent>
      </ContextMenu>
      {dropHere && ed.drop && (
        // Drawn over the line it falls at, so nothing under it shifts.
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute right-0 z-10 h-0.5 rounded-full",
            ed.drop.refused ? "bg-status-danger" : "bg-ring",
            ed.drop.place === "before" ? "top-0" : "bottom-0",
          )}
          style={{ left: (ed.drop.place === "inside" ? level : level - 1) * 16 }}
        >
          <span
            className={cn(
              "absolute right-1 rounded bg-popover px-1 text-xs shadow-sm",
              ed.drop.place === "before" ? "top-0" : "bottom-0",
              ed.drop.refused ? "text-status-danger" : "text-muted-foreground",
            )}
          >
            Drop {ed.drop.text}
            {ed.drop.refused && ": it can't go there"}
          </span>
        </div>
      )}
      {group && open && (
        <ul role="group" className="flex min-w-0 flex-col gap-0.5">
          <Lines nodes={kidsOf(node)} parent={path} level={level + 1} />
        </ul>
      )}
    </li>
  );
}

/** What a line says of its node: the outline's fields as chips, then its rules in words. */
function Summary({ node, id }: { node: Node; id: string }) {
  const { kind, subjects, labels, field } = useEditor();
  const offers = useContext(OffersContext);
  const fields = fieldsOf(kind, node);
  const chips: string[] = [];
  for (const name of kind.outline ?? []) {
    const f = fields[name];
    if (!f || f.kind === "rules") continue;
    const v = node[name];
    const label = f.label ?? title(name);
    if (f.kind === "boolean") {
      if (v === true) chips.push(label);
    } else if (f.kind === "number") {
      if (typeof v === "number" && v > f.min) chips.push(`${label} ${v}`);
    } else if (typeof v === "string" && v.trim() !== "") {
      if (f.kind === "enum") chips.push(f.valueLabels?.[v] ?? title(v));
      else if (f.kind === "pick")
        chips.push(
          `${label} ${offers.pickLabels?.[`${field}.${name}`]?.[v] ?? offers.labels[v] ?? v}`,
        );
      else if (f.kind === "text") chips.push(v.trim());
    }
  }
  const rulesKey = rulesKeyOf(kind, node);
  const rules = rulesKey ? fields[rulesKey] : undefined;
  return (
    <span id={id} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      {rulesKey && rules?.kind === "rules" && (
        <span
          className="min-w-0 max-w-full text-xs text-muted-foreground"
          title={rulesText(
            asList<unknown>(node[rulesKey]).map((r) => asList<Condition>(r)),
            subjects,
            labels,
            rules,
          )}
        >
          {rulesText(
            asList<unknown>(node[rulesKey]).map((r) => asList<Condition>(r)),
            subjects,
            labels,
            rules,
          )}
        </span>
      )}
      {chips.map((c) => (
        <span
          key={c}
          title={c}
          className="max-w-full rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
        >
          {c}
        </span>
      ))}
    </span>
  );
}

// ---- Menus -----------------------------------------------------------------------------------

type MenuParts = {
  Item: ComponentType<{
    variant?: "default" | "destructive";
    title?: string;
    "aria-disabled"?: boolean;
    onSelect?: (event: Event) => void;
    children: ReactNode;
  }>;
  Sub: ComponentType<{ children: ReactNode }>;
  SubTrigger: ComponentType<{ title?: string; children: ReactNode }>;
  SubContent: ComponentType<{ children: ReactNode }>;
  Separator: ComponentType;
};

const DROPDOWN: MenuParts = {
  Item: DropdownMenuItem,
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
  Separator: DropdownMenuSeparator,
};
const CONTEXT: MenuParts = {
  Item: ContextMenuItem,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
  Separator: ContextMenuSeparator,
};

/** The item's words, and below them, while it can't be done, why (still readable). */
const Words = ({ label, reason }: { label: string; reason?: string | null }) => (
  <span className="flex min-w-0 flex-col">
    <span className={cn(reason && "text-muted-foreground")}>{label}</span>
    {reason && <span className="text-xs text-muted-foreground">{reason}</span>}
  </span>
);

/**
 * One action list feeds both menus of a line (right-click and the ⋯ button).
 * An action that can't be done stays focusable, so its reason can be reached.
 */
function Acts({ parts, acts }: { parts: MenuParts; acts: Act[] }) {
  const ed = useEditor();
  const { Item, Sub, SubTrigger, SubContent, Separator } = parts;
  /** Focus goes to the line a change leaves, not back to the menu's button. */
  const go = (run: (() => void) | undefined) => () => {
    ed.focusAfterMenu.current = true;
    run?.();
  };
  return (
    <>
      {acts.map((a) => {
        const off = !!a.reason || (a.subs !== undefined && a.subs.length === 0);
        const first = a.subs && a.subs.length === 1 ? a.subs[0] : undefined;
        return (
          <div key={a.key} role="none" className="contents">
            {a.apart && <Separator />}
            {a.subs && a.subs.length > 1 ? (
              <Sub>
                <SubTrigger title={a.reason ?? undefined}>
                  <Words label={a.label} reason={a.reason} />
                </SubTrigger>
                <SubContent>
                  {a.subs.map((s) => (
                    <Item key={s.label} onSelect={go(s.run)}>
                      {s.label}
                    </Item>
                  ))}
                </SubContent>
              </Sub>
            ) : (
              <Item
                variant={a.danger ? "destructive" : undefined}
                aria-disabled={off}
                title={a.reason ?? undefined}
                onSelect={(e) => (off ? e.preventDefault() : go(first ? first.run : a.run)())}
              >
                <Words label={a.label} reason={a.reason} />
              </Item>
            )}
          </div>
        );
      })}
    </>
  );
}

function RowMenu({ acts, name, tabbable }: { acts: Act[]; name: string; tabbable: boolean }) {
  const ed = useEditor();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          className="ml-auto shrink-0"
          aria-label={`Actions for ${name}`}
          tabIndex={tabbable ? 0 : -1}
          onClick={(e) => e.stopPropagation()}
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          // A change puts focus on the line it leaves the node on.
          if (ed.focusAfterMenu.current) {
            e.preventDefault();
            ed.focusAfterMenu.current = false;
          }
        }}
      >
        <Acts parts={DROPDOWN} acts={acts} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The toolbar's Add: one item per node the kind offers. */
export function AddMenu(props: {
  subs: { label: string; run: () => void }[];
  disabled: boolean;
  label: string;
  focusAfter: React.MutableRefObject<boolean>;
}) {
  const { subs, disabled, label, focusAfter } = props;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" disabled={disabled}>
          <PlusIcon />
          {label}
          <ChevronDownIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(e) => {
          if (focusAfter.current) {
            e.preventDefault();
            focusAfter.current = false;
          }
        }}
      >
        {subs.map((s) => (
          <DropdownMenuItem
            key={s.label}
            onSelect={() => {
              focusAfter.current = true;
              s.run();
            }}
          >
            {s.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
