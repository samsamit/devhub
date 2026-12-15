// The conditions fields of a customisation as one board (docs/specs/settings-projects.md,
// section 3): a box per field, its entries as rows dragged to reorder or to
// another box, Not shown for the parts no box names, and each row's rule
// ("Only when …") and tone edited under it. Split out of Customise.tsx.

import type { Doc } from "./Customise.tsx";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  TONES,
  type CustomisationItem,
  type Condition,
  type Entry,
  type Kind,
  type Tone,
} from "@dev-hub/core/client";
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  FieldLegend,
  FieldSet,
  ToggleGroup,
  ToggleGroupItem,
  ConditionRow,
  fresh,
  Gone,
  type ConditionNames as Names,
} from "@dev-hub/core/ui";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  EllipsisIcon,
  EyeOffIcon,
  GripVerticalIcon,
  PlusIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { asList, title, without } from "./inputs.tsx";
import {
  dropSpot,
  moveEntry,
  placePart,
  ruleText,
  unplacedParts,
  type Spot,
} from "./layout-board.ts";

/** A tone's text on its soft fill: core's status tokens, the only styling a document picks. */
const TONE_CLASS: Record<Tone, string> = {
  neutral: "bg-status-neutral-soft text-status-neutral",
  info: "bg-status-info-soft text-status-info",
  success: "bg-status-success-soft text-status-success",
  warning: "bg-status-warning-soft text-status-warning",
  danger: "bg-status-danger-soft text-status-danger",
  waiting: "bg-status-waiting-soft text-status-waiting",
};

type EntryRecord = { part: string; when: Condition[]; tone?: Tone };

const asRecord = (entry: Entry): EntryRecord =>
  typeof entry === "string" ? { part: entry, when: [] } : { ...entry, when: entry.when ?? [] };

/** An entry with nothing but its part is written as the name alone. */
const asEntry = ({ part, when, tone }: EntryRecord): Entry =>
  when.length === 0 && !tone
    ? part
    : { part, ...(when.length > 0 ? { when } : {}), ...(tone ? { tone } : {}) };

/** What a drag carries: an entry at its spot, or a part from Not shown. */
type Dragged = { from: Spot; part: string } | { from: null; part: string };
/** Where a drop lands: before an entry or at a list's end, or Not shown (null). */
type Target = { to: Spot | null };

const DRAG = { activationConstraint: { distance: 6 } };
/** Where the pointer is, and only there: let go over nothing, and nothing moves. */
const collide: CollisionDetection = pointerWithin;

type Board = {
  fields: [string, Kind][];
  doc: Doc;
  item: CustomisationItem;
  names: Names;
  /** A field's label, for menus and names ("Below"). */
  labelOf: (field: string) => string;
  partLabel: (part: string) => string;
  onChange: (doc: Doc) => void;
};

export function LayoutBoard(props: Omit<Board, "labelOf" | "partLabel">) {
  const { fields, doc, item, names, onChange } = props;
  const board: Board = {
    ...props,
    labelOf: (field) => {
      const kind = fields.find(([f]) => f === field)?.[1];
      return kind?.label ?? title(field);
    },
    // A fixed part has no label of its own: its name, capitalised ("key" → "Key"); a gone
    // name read from records stays as written.
    partLabel: (part) => names.labels[part] ?? (part.includes(".") ? part : title(part)),
  };
  const [dragging, setDragging] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, DRAG));
  const unplaced = unplacedParts(
    doc,
    fields.map(([f]) => f),
    item.parts,
  );
  const onDragStart = ({ active }: DragStartEvent) =>
    setDragging((active.data.current as Dragged | undefined)?.part ?? null);
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    const dragged = active.data.current as Dragged | undefined;
    const target = over?.data.current as Target | undefined;
    if (!dragged || !target) return;
    const to = dropSpot(dragged.from, target.to);
    if (dragged.from) onChange(moveEntry(doc, dragged.from, to));
    else if (to) onChange(placePart(doc, dragged.part, to));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collide}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDragging(null)}
      accessibility={{
        announcements: {
          onDragStart: ({ active }) => {
            const part = (active.data.current as Dragged | undefined)?.part;
            return `Picked up ${part ? board.partLabel(part) : "a part"}.`;
          },
          onDragOver: () => undefined,
          onDragEnd: () => "Dropped.",
          onDragCancel: () => "Moving cancelled.",
        },
      }}
    >
      <div className="flex min-w-0 flex-col gap-3">
        {fields.map(([field, kind]) => (
          <FieldBox key={field} field={field} kind={kind} board={board} unplaced={unplaced} />
        ))}
        <NotShown parts={unplaced} board={board} />
      </div>
      {/* On the body: Settings' dialog is a transformed, clipped box, which would offset and
          cut a fixed overlay drawn inside it. */}
      {createPortal(
        <DragOverlay dropAnimation={null}>
          {dragging ? (
            <span className="inline-flex rounded-md border bg-background px-2 py-1 text-sm shadow-md">
              {board.partLabel(dragging)}
            </span>
          ) : null}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}

/** Where a drop lands: the rows' drop targets and a list's end. */
function useDrop(id: string, to: Spot | null) {
  const drop = useDroppable({ id, data: { to } satisfies Target });
  return { ref: drop.setNodeRef, over: drop.isOver };
}

function FieldBox(props: { field: string; kind: Kind; board: Board; unplaced: string[] }) {
  const { field, kind, board, unplaced } = props;
  const { doc } = board;
  const label = board.labelOf(field);
  const entries = asList<Entry>(doc[field]).map(asRecord);
  const end = useDrop(`end:${field}`, { field, index: entries.length });
  const setEntries = (next: EntryRecord[]) =>
    board.onChange({ ...doc, [field]: next.map(asEntry) });
  return (
    <FieldSet className="min-w-0 gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <FieldLegend variant="label" className="mb-0">
          {label}
        </FieldLegend>
        {kind.description && (
          <span className="text-sm text-muted-foreground">{kind.description}</span>
        )}
      </div>
      {entries.length > 0 && (
        <ul className="flex flex-col gap-1">
          {entries.map((entry, i) => (
            <EntryRow
              // The part and which copy of it: a row keeps its key (and the focus of its menu)
              // while it moves within the list.
              key={`${entry.part}#${entries.slice(0, i).filter((e) => e.part === entry.part).length}`}
              field={field}
              index={i}
              count={entries.length}
              entry={entry}
              board={board}
              onChange={(next) => setEntries(entries.map((e, j) => (j === i ? next : e)))}
            />
          ))}
        </ul>
      )}
      <div
        ref={end.ref}
        className={cn(
          "flex flex-wrap items-center gap-2 rounded-md border border-dashed border-transparent px-1",
          // With rows and nothing to add, a thin strip: still a place to drop at the end.
          entries.length === 0 || unplaced.length > 0 ? "min-h-8" : "min-h-3",
          entries.length === 0 && "border-border",
          end.over && "border-ring bg-accent",
        )}
      >
        {entries.length === 0 && (
          <span className="text-sm text-muted-foreground">
            {unplaced.length > 0 ? "Nothing here. Drag a part here or add one." : "Nothing here."}
          </span>
        )}
        {unplaced.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="xs" className="text-muted-foreground">
                <PlusIcon />
                Add to {label}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>Not shown</DropdownMenuLabel>
              {unplaced.map((part) => (
                <DropdownMenuItem
                  key={part}
                  onSelect={() =>
                    board.onChange(placePart(doc, part, { field, index: entries.length }))
                  }
                >
                  {board.partLabel(part)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </FieldSet>
  );
}

function EntryRow(props: {
  field: string;
  index: number;
  count: number;
  entry: EntryRecord;
  board: Board;
  onChange: (entry: EntryRecord) => void;
}) {
  const { field, index, count, entry, board, onChange } = props;
  const { doc, item, names } = board;
  const [open, setOpen] = useState(false);
  const editor = useId();
  const from: Spot = { field, index };
  const drag = useDraggable({
    id: `entry:${field}:${index}`,
    data: { from, part: entry.part } satisfies Dragged,
  });
  const drop = useDrop(`before:${field}:${index}`, from);
  const what = board.partLabel(entry.part);
  const where = `${board.labelOf(field)} ${index + 1}`;
  const rule = ruleText(entry.when, item.subjects, names.labels);
  const gone = names.stale.has(entry.part);
  const move = (to: Spot | null) => board.onChange(moveEntry(doc, from, to));
  const others = board.fields.map(([f]) => f).filter((f) => f !== field);
  return (
    <li
      ref={drop.ref}
      className={cn(
        "flex flex-col rounded-md border bg-card",
        drop.over && "border-t-2 border-t-ring",
        drag.isDragging && "opacity-50",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5 py-1 pr-1 pl-0.5">
        {/* The pointer's handle; the "…" menu does the same moves from the keyboard. */}
        <span
          ref={drag.setNodeRef}
          {...drag.listeners}
          aria-hidden
          title="Drag to move"
          className="flex h-6 w-4 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground"
        >
          <GripVerticalIcon className="size-3.5" />
        </span>
        <span
          className={cn(
            "min-w-0 shrink truncate rounded-sm px-1 text-sm",
            entry.tone && TONE_CLASS[entry.tone],
          )}
          title={entry.part}
        >
          {what}
        </span>
        {gone && <Gone />}
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={open}
          aria-controls={editor}
          aria-label={`Rule for ${what}: ${rule}`}
          className="min-w-0 flex-1 justify-start font-normal text-muted-foreground"
          onClick={() => setOpen(!open)}
        >
          <span className="truncate">{rule}</span>
          <ChevronDownIcon className={cn("transition-transform", open && "rotate-180")} />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${what} in ${where}`}>
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={index === 0}
              onSelect={() => move({ field, index: index - 1 })}
            >
              <ArrowUpIcon />
              Move up
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={index === count - 1}
              onSelect={() => move({ field, index: index + 2 })}
            >
              <ArrowDownIcon />
              Move down
            </DropdownMenuItem>
            {others.map((f) => (
              <DropdownMenuItem
                key={f}
                onSelect={() => move({ field: f, index: asList(doc[f]).length })}
              >
                <ArrowRightIcon />
                Move to {board.labelOf(f)}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => move(null)}>
              <EyeOffIcon />
              Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open && (
        <div id={editor} className="flex flex-col gap-2 border-t px-2 py-2">
          <EntryTone
            label={`${where} tone`}
            value={entry.tone}
            onChange={(tone) => onChange({ ...entry, tone })}
          />
          {entry.when.map((condition, j) => (
            <ConditionRow
              key={j}
              first={j === 0}
              label={`${where} condition ${j + 1}`}
              condition={condition}
              subjects={item.subjects}
              names={names}
              onChange={(c) =>
                onChange({ ...entry, when: entry.when.map((x, k) => (k === j ? c : x)) })
              }
              onRemove={() => onChange({ ...entry, when: without(entry.when, j) })}
            />
          ))}
          {item.subjects.length > 0 && (
            <Button
              variant="ghost"
              size="xs"
              className="self-start text-muted-foreground"
              onClick={() =>
                onChange({ ...entry, when: [...entry.when, fresh(item.subjects[0]!)] })
              }
            >
              <PlusIcon />
              {entry.when.length === 0 ? "Only when…" : "And…"}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** The tone: none, or one of core's status tones, each a swatch with its name. */
function EntryTone(props: {
  label: string;
  value: Tone | undefined;
  onChange: (tone: Tone | undefined) => void;
}) {
  const { label, value, onChange } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-20 text-xs text-muted-foreground">Tone</span>
      <ToggleGroup
        type="single"
        size="sm"
        spacing={1}
        aria-label={label}
        value={value ?? "none"}
        onValueChange={(next) => onChange(next && next !== "none" ? (next as Tone) : undefined)}
        className="flex-wrap"
      >
        <ToggleGroupItem value="none" aria-label="No tone" className="px-2 text-xs">
          None
        </ToggleGroupItem>
        {TONES.map((tone) => (
          <ToggleGroupItem key={tone} value={tone} aria-label={tone} className="px-1.5">
            <span className={cn("rounded-sm px-1 text-xs", TONE_CLASS[tone])}>{tone}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

/** The parts no box names: drag one into a box, or add it from its menu. */
function NotShown({ parts, board }: { parts: string[]; board: Board }) {
  const drop = useDrop("unplaced", null);
  return (
    <section
      ref={drop.ref}
      aria-label="Not shown"
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-dashed p-3",
        drop.over && "border-ring bg-accent",
      )}
    >
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-sm font-medium">Not shown</span>
        <span className="text-sm text-muted-foreground">
          {board.item.unplaced ?? "Parts here don't show. Drag one into a box to show it."}
        </span>
      </div>
      {parts.length === 0 ? (
        <p className="text-sm text-muted-foreground">Every part shows somewhere.</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {parts.map((part) => (
            <UnplacedPart key={part} part={part} board={board} />
          ))}
        </ul>
      )}
    </section>
  );
}

function UnplacedPart({ part, board }: { part: string; board: Board }) {
  const drag = useDraggable({ id: `part:${part}`, data: { from: null, part } satisfies Dragged });
  const label = board.partLabel(part);
  return (
    <li
      className={cn(
        "flex items-center gap-0.5 rounded-md border bg-card py-0.5 pr-0.5 pl-0.5",
        drag.isDragging && "opacity-50",
      )}
    >
      <span
        ref={drag.setNodeRef}
        {...drag.listeners}
        aria-hidden
        title="Drag into a box"
        className="flex h-6 w-4 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground"
      >
        <GripVerticalIcon className="size-3.5" />
      </span>
      <span className="px-0.5 text-sm" title={part}>
        {label}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={`Show ${label}`}>
            <PlusIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {board.fields.map(([field]) => (
            <DropdownMenuItem
              key={field}
              onSelect={() =>
                board.onChange(
                  placePart(board.doc, part, { field, index: asList(board.doc[field]).length }),
                )
              }
            >
              Add to {board.labelOf(field)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
