// Dragging a line of the tree editor (pointer or keyboard, dnd-kit): where a
// drop would put it, said on the line it is over, and the drop itself.

import {
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DndContextProps,
  type DragMoveEvent,
} from "@dnd-kit/core";
import type { TreeKind } from "@dev-hub/core/client";
import { useRef, useState } from "react";
import {
  dropReason,
  isBranch,
  labelOf,
  nodeAt,
  samePath,
  type Node,
  type Path,
  type Target,
} from "./tree-edit.ts";

export type Drop = {
  path: Path;
  place: "before" | "inside" | "after";
  text: string;
  refused: boolean;
};

type Over = { path: Path; top: number; height: number };

/** A drag is over the line whose row holds the pointer; with no pointer (keys), the one under the box's centre. */
const collide: CollisionDetection = (args) => {
  const hit = pointerWithin(args);
  if (hit.length > 0) return hit;
  const box = args.collisionRect;
  const centre = box.top + box.height / 2;
  for (const container of args.droppableContainers) {
    const rect = args.droppableRects.get(container.id);
    if (rect && rect.top <= centre && centre < rect.top + rect.height)
      return [{ id: container.id }];
  }
  return [];
};

/**
 * The drag of one tree: `dnd` is for the DndContext, `drop` the place a drop
 * would put the line (to draw), `dragging` the line held. `move` does a
 * drop; `say` tells why one is refused.
 */
export function useTreeDrag(args: {
  kind: TreeKind;
  roots: readonly Node[];
  move: (from: Path, target: Target, said: string) => void;
  say: (text: string) => void;
}) {
  const { kind, roots, move, say } = args;
  const [drop, setDrop] = useState<Drop | null>(null);
  const [dragging, setDragging] = useState<Path | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );
  // The line a drag is over, kept from the library's over events (a move event may still hold the last one).
  const overRef = useRef<Over | null>(null);
  const overOf = (over: DragMoveEvent["over"]): Over | null =>
    over
      ? { path: over.data.current?.path as Path, top: over.rect.top, height: over.rect.height }
      : null;

  /** Where a drag over a line would put the node, from the dragged box's centre. */
  const targetFor = (
    over: Over | null,
    box: { top: number; height: number } | null | undefined,
  ): { target: Target; text: string; over: Path; place: Drop["place"] } | null => {
    const node = over ? nodeAt(roots, over.path) : undefined;
    if (!over || !node) return null;
    const centre = box ? box.top + box.height / 2 : over.top;
    const fraction = (centre - over.top) / Math.max(1, over.height);
    const group = isBranch(node);
    // The top part of a list line, and of the first line of any list, drops before it.
    const first = over.path[over.path.length - 1] === 0;
    const name = labelOf(kind, node);
    if (fraction < 0.3 && (!group || first))
      return {
        target: { before: over.path },
        text: `before ${name}`,
        over: over.path,
        place: "before",
      };
    if (group && fraction <= 0.7)
      return {
        target: { inside: over.path },
        text: `inside ${name}`,
        over: over.path,
        place: "inside",
      };
    return { target: { after: over.path }, text: `after ${name}`, over: over.path, place: "after" };
  };

  const show = (e: Pick<DragMoveEvent, "active">) => {
    const t = targetFor(overRef.current, e.active.rect.current.translated);
    const from = e.active.data.current?.path as Path;
    if (!t) return setDrop((d) => (d ? null : d));
    const refused = dropReason(kind, roots, from, t.target) !== null;
    setDrop((d) =>
      d && samePath(d.path, t.over) && d.text === t.text && d.refused === refused
        ? d
        : { path: t.over, place: t.place, text: t.text, refused },
    );
  };
  const end = () => {
    overRef.current = null;
    setDrop(null);
    setDragging(null);
  };

  const dnd: Pick<
    DndContextProps,
    | "sensors"
    | "collisionDetection"
    | "onDragStart"
    | "onDragOver"
    | "onDragMove"
    | "onDragEnd"
    | "onDragCancel"
    | "accessibility"
  > = {
    sensors,
    collisionDetection: collide,
    onDragStart: ({ active }) => setDragging(active.data.current?.path as Path),
    onDragOver: (e) => {
      overRef.current = overOf(e.over);
      show(e);
    },
    onDragMove: show,
    onDragEnd: (e) => {
      const t = targetFor(overOf(e.over), e.active.rect.current.translated);
      const from = e.active.data.current?.path as Path;
      end();
      if (!t) return;
      const why = dropReason(kind, roots, from, t.target);
      if (why) return say(`Not moved: ${why}`);
      move(from, t.target, t.text.replace(/^inside /, "into "));
    },
    onDragCancel: end,
    accessibility: {
      announcements: {
        onDragStart: ({ active }) => {
          const node = nodeAt(roots, active.data.current?.path as Path);
          return `Picked up ${node ? labelOf(kind, node) : "a line"}. Arrow keys move it, space drops it.`;
        },
        onDragOver: ({ active, over }) => {
          const t = targetFor(overOf(over), active.rect.current.translated);
          return t ? `Would go ${t.text}.` : undefined;
        },
        // The editor says the move itself, politely, once it is made.
        onDragEnd: () => "Dropped.",
        onDragCancel: () => "Moving cancelled.",
      },
    },
  };
  return { dnd, drop, dragging };
}
