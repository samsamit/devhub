// The tree editor of core's generic form (P8, ADR 0017): one `tree` field,
// edited as an outline of its nodes and, beside it, the fields of the node
// picked. It knows only the kind (fields, branch and leaf, key, outline, add,
// the limits), never what a feature makes of it. A node is added, nested,
// duplicated, moved (by menu, or dragged by pointer or keyboard) and
// removed; each move is announced politely and focus stays on the line.
// On a narrow page the outline and the fields take turns, with a back arrow.

import { DndContext } from "@dnd-kit/core";
import type { Subject, TreeKind } from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  type ConditionNames as Names,
} from "@dev-hub/core/ui";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { asList, useWidth } from "./inputs.tsx";
import {
  afterInsert,
  afterRemove,
  cloneNode,
  countNodes,
  isBranch,
  kidsOf,
  labelOf,
  limitReason,
  listAt,
  movesOf,
  nodeAt,
  pathKey,
  place,
  plural,
  positionText,
  removeAt,
  renamed,
  replaceAt,
  samePath,
  startsWith,
  type MoveKind,
  type Node,
  type Path,
  type Target,
  type TreeEditorProblem,
} from "./tree-edit.ts";
import { useTreeDrag } from "./tree-drag.ts";
import { AddMenu, EditorContext, Lines, type Act, type Editor } from "./TreeOutline.tsx";
import { NodeFields } from "./TreeFields.tsx";

/** Below this width the outline and the picked node's fields take turns. */
const NARROW_PX = 560;

export type { TreeEditorProblem };

export type TreeEditorProps = {
  field: string;
  label: string;
  kind: TreeKind;
  value: unknown;
  subjects: Subject[];
  names: Names;
  /** Names for conditions' subjects (`field.plan` → "Plan"). */
  labels: Record<string, string>;
  problem: TreeEditorProblem | null;
  /** The picked node; the preview picks too. */
  selected: Path | null;
  onSelect: (path: Path | null) => void;
  onChange: (value: Node[]) => void;
  /** Shown in the empty tree beside the add buttons (the presets). */
  empty?: ReactNode;
};

export function TreeEditor(props: TreeEditorProps) {
  const { field, label, kind, value, subjects, labels, problem, selected, onSelect, onChange } =
    props;
  const roots = asList<Node>(value);
  const rootRef = useRef<HTMLDivElement>(null);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const width = useWidth(element);
  const narrow = width > 0 && width < NARROW_PX;
  // On a narrow page: the fields of the picked node, instead of the outline.
  const [drilled, setDrilled] = useState(false);
  const [, rerender] = useState(0);
  const collapsed = useRef(new Set<string>()).current;
  const uid = useId();
  const [said, setSaid] = useState("");
  const [removing, setRemoving] = useState<Path | null>(null);
  const focusNext = useRef<Path | null>(null);
  const focusAfterMenu = useRef(false);
  const headingId = useId();

  const picked = selected ? nodeAt(roots, selected) : undefined;
  const pickedPath = picked ? selected : null;

  // Focus goes to the line a change leaves a node on, once it is drawn.
  useEffect(() => {
    const path = focusNext.current;
    if (!path) return;
    focusNext.current = null;
    const go = () =>
      rootRef.current?.querySelector<HTMLElement>(`[data-tree-path="${pathKey(path)}"]`)?.focus();
    go();
    // After the drag library's own restore of focus to its handle.
    requestAnimationFrame(() => requestAnimationFrame(go));
  });

  /** Folded groups keep their fold through a change: their paths follow the nodes. */
  const remapFolds = (op: { insert: Path } | { remove: Path } | { move: Path; to: Path }) => {
    const next = new Set<string>();
    for (const key of collapsed) {
      const p = key.split(".").map(Number);
      let q: Path | null;
      if ("remove" in op) q = afterRemove(p, op.remove);
      else if ("insert" in op) q = afterInsert(p, op.insert);
      else if (startsWith(p, op.move)) q = [...op.to, ...p.slice(op.move.length)];
      else {
        const r = afterRemove(p, op.move);
        q = r && afterInsert(r, op.to);
      }
      if (q) next.add(pathKey(q));
    }
    collapsed.clear();
    for (const key of next) collapsed.add(key);
  };

  const commit = (
    next: Node[],
    path: Path | null,
    announce: string | undefined,
    op: Parameters<typeof remapFolds>[0],
  ) => {
    remapFolds(op);
    onChange(next);
    if (path) {
      focusNext.current = path;
      onSelect(path);
    } else onSelect(null);
    if (announce) setSaid(announce);
  };

  /** Opens every node above the path, so its line is drawn. */
  const reveal = useCallback(
    (path: Path) => {
      for (let n = 1; n < path.length; n++) collapsed.delete(pathKey(path.slice(0, n)));
    },
    [collapsed],
  );

  const select = (path: Path) => {
    reveal(path);
    onSelect(path);
    if (narrow) setDrilled(true);
  };

  // A pick from outside (the preview) opens the lines above it.
  useEffect(() => {
    if (selected && nodeAt(roots, selected)) {
      const hidden = selected
        .slice(0, -1)
        .some((_, n) => collapsed.has(pathKey(selected.slice(0, n + 1))));
      if (hidden) {
        reveal(selected);
        rerender((n) => n + 1);
      }
    }
  }, [selected, roots, collapsed, reveal]);

  const addable = kind.add;
  /** The add menu's items for a place: each with why it can't be added, if it can't. */
  const adds = (target: Target) =>
    addable.map((a) => {
      const node = a.node as Node;
      return { label: a.label, node, reason: limitReason(kind, roots, target, node) };
    });
  const add = (target: Target, a: (typeof addable)[number]) => {
    const parent =
      "inside" in target
        ? target.inside
        : ("before" in target ? target.before : target.after).slice(0, -1);
    const siblings = listAt(roots, parent) ?? [];
    const node = renamed(kind, siblings, cloneNode(a.node as Node));
    // An added node stays before a last one that takes every ticket; a move goes where it's put.
    const result = place(kind, roots, node, target, {
      keepBeforeCatchAll: kind.lastTakesRest === true,
    });
    commit(
      result.roots,
      result.path,
      `${a.label} added, ${positionText(result.path, listAt(result.roots, result.path.slice(0, -1))?.length ?? 1)}`,
      { insert: result.path },
    );
  };
  const addSubs = (target: Target) =>
    adds(target)
      .filter((a) => a.reason === null)
      .map((a, i) => ({ label: a.label, run: () => add(target, addable[i]!) }));
  const addReason = (target: Target) => {
    const all = adds(target);
    return all.length > 0 && all.every((a) => a.reason) ? all[0]!.reason : null;
  };

  const move = (path: Path, target: Target, said: string) => {
    const node = nodeAt(roots, path)!;
    const result = place(kind, roots, node, target, { from: path });
    // Where it already was: nothing moved, nothing said.
    if (samePath(result.path, path)) return;
    const size = listAt(result.roots, result.path.slice(0, -1))?.length ?? 1;
    commit(
      result.roots,
      result.path,
      `${labelOf(kind, node)} moved ${said}, ${positionText(result.path, size)}`,
      { move: path, to: result.path },
    );
  };

  const actions = (path: Path): Act[] => {
    const node = nodeAt(roots, path)!;
    const group = isBranch(node);
    const moves = movesOf(kind, roots, path);
    const doMove = (m: MoveKind, said: string) => () =>
      moves[m].target && move(path, moves[m].target!, said);
    const copy = (): Act => {
      const siblings = listAt(roots, path.slice(0, -1)) ?? [];
      const target: Target = { after: path };
      const dup = renamed(kind, siblings, cloneNode(node));
      const reason = limitReason(kind, roots, target, dup);
      return {
        key: "duplicate",
        label: "Duplicate",
        reason,
        run: () => {
          const result = place(kind, roots, dup, target);
          commit(result.roots, result.path, `${labelOf(kind, node)} duplicated`, {
            insert: result.path,
          });
        },
      };
    };
    const list: Act[] = [];
    if (group) {
      const target: Target = { inside: path };
      list.push({
        key: "add-inside",
        label: "Add inside",
        reason: addReason(target),
        subs: addSubs(target),
      });
    }
    const after: Target = { after: path };
    list.push(
      { key: "add-after", label: "Add after", reason: addReason(after), subs: addSubs(after) },
      copy(),
      {
        key: "up",
        label: moves.up.label,
        reason: moves.up.reason,
        run: doMove("up", "up"),
        apart: true,
      },
      {
        key: "down",
        label: moves.down.label,
        reason: moves.down.reason,
        run: doMove("down", "down"),
      },
      {
        key: "into",
        label: moves.into.label,
        reason: moves.into.reason,
        run: doMove("into", `into ${moves.into.by}`),
      },
      {
        key: "out",
        label: moves.out.label,
        reason: moves.out.reason,
        run: doMove("out", `out of ${moves.out.by}`),
      },
      {
        key: "remove",
        label: "Remove",
        apart: true,
        danger: true,
        run: () => (kidsOf(node).length > 0 ? setRemoving(path) : remove(path)),
      },
    );
    return list;
  };

  const remove = (path: Path) => {
    const node = nodeAt(roots, path)!;
    const next = removeAt(roots, path);
    const siblings = listAt(next, path.slice(0, -1)) ?? [];
    const i = path[path.length - 1]!;
    const to: Path | null =
      siblings.length > 0
        ? [...path.slice(0, -1), Math.min(i, siblings.length - 1)]
        : path.length > 1
          ? path.slice(0, -1)
          : null;
    commit(next, to, `${labelOf(kind, node)} removed`, { remove: path });
    if (narrow) setDrilled(false);
  };

  const { dnd, drop, dragging } = useTreeDrag({ kind, roots, move, say: setSaid });

  // Tab reaches one line: the picked one, or the nearest above it that is drawn (a fold hides it).
  const tabPath: Path = (() => {
    if (!pickedPath) return [0];
    for (let n = 1; n < pickedPath.length; n++)
      if (collapsed.has(pathKey(pickedPath.slice(0, n)))) return pickedPath.slice(0, n);
    return pickedPath;
  })();

  const editor: Editor = {
    field,
    kind,
    roots,
    subjects,
    labels,
    problem,
    selected: pickedPath,
    collapsed,
    tabPath,
    uid,
    select,
    toggle: (path) => {
      const key = pathKey(path);
      if (collapsed.has(key)) collapsed.delete(key);
      else collapsed.add(key);
      rerender((n) => n + 1);
    },
    actions,
    drop,
    dragging,
    focusAfterMenu,
  };

  const topAdd = addSubs({ inside: [] });
  const topReason = addReason({ inside: [] });
  const total = countNodes(roots);

  const setField = (path: Path, key: string, v: unknown) => {
    const node = nodeAt(roots, path)!;
    onChange(replaceAt(roots, path, { ...node, [key]: v }));
  };

  const outline =
    roots.length === 0 ? (
      <Empty className="border border-dashed p-4">
        <EmptyHeader>
          <EmptyTitle>No {label.toLowerCase()} yet</EmptyTitle>
          <EmptyDescription>Add the first {kind.noun ?? "entry"}.</EmptyDescription>
        </EmptyHeader>
        <div className="flex flex-wrap justify-center gap-2">
          {adds({ inside: [] }).map((a, i) => (
            <Button
              key={a.label}
              size="sm"
              variant="outline"
              disabled={a.reason !== null}
              onClick={() => add({ inside: [] }, addable[i]!)}
            >
              <PlusIcon />
              {a.label}
            </Button>
          ))}
        </div>
        {props.empty}
      </Empty>
    ) : (
      <>
        <DndContext {...dnd}>
          <EditorContext.Provider value={editor}>
            <ul role="tree" aria-labelledby={headingId} className="flex min-w-0 flex-col gap-0.5">
              <Lines nodes={roots} parent={[]} level={1} />
            </ul>
          </EditorContext.Provider>
        </DndContext>
      </>
    );

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <AddMenu
        subs={topAdd}
        disabled={topAdd.length === 0}
        label="Add"
        focusAfter={focusAfterMenu}
      />
      <span className="text-xs text-muted-foreground">
        {topReason ?? `${total} of ${kind.max} ${plural(kind)}`}
      </span>
    </div>
  );

  const fields = picked && pickedPath && (
    <NodeFields
      field={field}
      kind={kind}
      node={picked}
      path={pickedPath}
      subjects={subjects}
      names={props.names}
      labels={labels}
      problem={problem}
      focusHeading={narrow}
      onChange={(key, v) => setField(pickedPath, key, v)}
    />
  );
  const none = (
    <p className="text-sm text-muted-foreground">
      {roots.length === 0 ? "Nothing to edit yet." : "Pick a line to change it."}
    </p>
  );
  // A problem on a node other than the one in view is said under the outline.
  const elsewhere =
    problem &&
    !(problem.path && pickedPath && samePath(problem.path, pickedPath) && (!narrow || drilled));

  const outlineBlock = (
    <div className="flex min-w-0 flex-col gap-2">
      {outline}
      {roots.length > 0 && toolbar}
      {elsewhere && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-status-danger">
          <span className="min-w-0 flex-1">{problem.text}</span>
          {problem.path && nodeAt(roots, problem.path) && (
            <Button size="xs" variant="outline" onClick={() => select(problem.path!)}>
              Show it
            </Button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div
      ref={(el) => {
        rootRef.current = el;
        setElement(el);
      }}
      className="flex min-w-0 flex-col gap-2"
    >
      <p id={headingId} className="sr-only">
        {label} outline
      </p>
      {narrow ? (
        drilled && fields ? (
          <div className="flex min-w-0 flex-col gap-3">
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              onClick={() => {
                // Back to the line it came from.
                focusNext.current = pickedPath;
                setDrilled(false);
              }}
            >
              <ArrowLeftIcon />
              Back to the outline
            </Button>
            {fields}
          </div>
        ) : (
          outlineBlock
        )
      ) : (
        <div className="grid min-w-0 grid-cols-5 gap-4">
          <div className="col-span-2 min-w-0">{outlineBlock}</div>
          <div className="col-span-3 min-w-0">{fields ?? (roots.length > 0 ? none : null)}</div>
        </div>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {said}
      </p>
      {removing && (
        <AlertDialog open onOpenChange={(open) => !open && setRemoving(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Remove {nodeAt(roots, removing) ? labelOf(kind, nodeAt(roots, removing)!) : "it"}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                It holds {countNodes(kidsOf(nodeAt(roots, removing) ?? {}))} more; they go with it.
                Undo changes brings them back before you save.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => remove(removing)}>Remove</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
