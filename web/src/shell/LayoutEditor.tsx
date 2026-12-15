// The layout editor of core's generic form (P8, ADR 0005,
// docs/specs/ticket-layouts.md 4): one `layout` field, edited as its rows,
// each with Left, Center and Right boxes of items. An item is dragged to
// another box (its menu does the same from the keyboard) and opened to choose
// what fits it only: an element its part allows, the options that element
// supports, a priority and when it shows. The title is held once and never
// removed, nor its row. Not shown holds the parts no row names.

import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  BADGE_STYLES,
  elementsFor,
  LAYOUT_TONES,
  MAX_LAYOUT_ROWS,
  PRIORITIES,
  SIZES,
  SLOTS,
  supports,
  WEIGHTS,
  type Condition,
  type CustomisationItem,
  type Element,
  type Layout,
  type LayoutItem,
  type LayoutKind,
  type LayoutOption,
  type LayoutTone,
  type Slot,
} from "@dev-hub/core/client";
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  FieldDescription,
  FieldLegend,
  FieldSet,
  Switch,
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
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { title } from "./inputs.tsx";
import { ruleText } from "./layout-board.ts";
import {
  addRow,
  dropSpot,
  fitsIn,
  holdsTitle,
  moveItem,
  moveRow,
  newItem,
  normalised,
  placeItem,
  removeRow,
  setItem,
  unplacedParts,
  withElement,
  withOption,
  type ItemSpot,
} from "./layout-moves.ts";

const ELEMENT_LABELS: Record<Element, string> = {
  text: "Text",
  badge: "Badge",
  chip: "Chip",
  dot: "Dot",
  icon: "Icon and text",
  link: "Link",
};
const SLOT_LABELS: Record<Slot, string> = { left: "Left", center: "Center", right: "Right" };
const SIZE_LABELS = { xs: "Small", sm: "Medium", base: "Large" } as const;
const WEIGHT_LABELS = { normal: "Normal", medium: "Medium", semibold: "Bold" } as const;
const PRIORITY_LABELS = { keep: "Keep", high: "High", normal: "Normal", low: "Low" } as const;
const STYLE_LABELS = { soft: "Soft", outline: "Outline" } as const;

/** A tone's swatch: core's status tokens (and muted); auto shows as the plain text colour. */
const LAYOUT_SWATCH: Record<LayoutTone, string> = {
  auto: "",
  neutral: "bg-status-neutral-soft text-status-neutral",
  info: "bg-status-info-soft text-status-info",
  success: "bg-status-success-soft text-status-success",
  warning: "bg-status-warning-soft text-status-warning",
  danger: "bg-status-danger-soft text-status-danger",
  waiting: "bg-status-waiting-soft text-status-waiting",
  muted: "bg-muted text-muted-foreground",
};

const asRows = (value: unknown): Layout => (Array.isArray(value) ? (value as Layout) : []);
const where = (s: ItemSpot) => `Row ${s.row + 1}, ${SLOT_LABELS[s.slot]}`;

/** What a drag carries: an item at its spot, or a part from Not shown. */
type Dragged = { from: ItemSpot | null; part: string };
/** Where a drop lands: before an item or at a slot's end, or Not shown (null). */
type Target = { to: ItemSpot | null };

type Editor = {
  kind: LayoutKind;
  rows: Layout;
  item: CustomisationItem;
  names: Names;
  partLabel: (part: string) => string;
  set: (rows: Layout) => void;
  open: ItemSpot | null;
  setOpen: (spot: ItemSpot | null) => void;
};

export function LayoutEditor(props: {
  field: string;
  kind: LayoutKind & { label?: string; description?: string };
  value: unknown;
  item: CustomisationItem;
  names: Names;
  onChange: (rows: Layout) => void;
}) {
  const { kind, item, names, onChange } = props;
  // An element a part no longer allows is shown, and saved, as the part's first.
  const rows = normalised(asRows(props.value), kind, item.partTypes);
  const [open, setOpen] = useState<ItemSpot | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const editor: Editor = {
    kind,
    rows,
    item,
    names,
    // A fixed part has no label of its own: its name, capitalised; a gone one stays as written.
    partLabel: (part) => names.labels[part] ?? (part.includes(".") ? part : title(part)),
    set: (next) => {
      setOpen(null);
      onChange(next);
    },
    open,
    setOpen,
  };
  const unplaced = unplacedParts(rows, item.parts);
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    const dragged = active.data.current as Dragged | undefined;
    const target = over?.data.current as Target | undefined;
    if (!dragged || !target) return;
    if (dragged.from) {
      const to = target.to ? dropSpot(dragged.from, target.to) : null;
      const moving = rows[dragged.from.row]?.[dragged.from.slot][dragged.from.index];
      // A copy the slot can't hold stays where it was.
      if (to && moving && !fitsIn(rows, moving, to, dragged.from)) return;
      editor.set(moveItem(rows, dragged.from, to, kind.title));
    } else if (target.to) {
      editor.set(placeItem(rows, newItem(dragged.part, kind, item.partTypes), target.to));
    }
  };
  const label = kind.label ?? title(props.field);
  return (
    <FieldSet className="min-w-0 gap-2">
      <FieldLegend variant="label" className="mb-0">
        {label}
      </FieldLegend>
      {kind.description && <FieldDescription>{kind.description}</FieldDescription>}
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={({ active }: DragStartEvent) =>
          setDragging((active.data.current as Dragged | undefined)?.part ?? null)
        }
        onDragEnd={onDragEnd}
        onDragCancel={() => setDragging(null)}
        accessibility={{
          announcements: {
            onDragStart: ({ active }) => {
              const part = (active.data.current as Dragged | undefined)?.part;
              return `Picked up ${part ? editor.partLabel(part) : "an item"}.`;
            },
            onDragOver: () => undefined,
            onDragEnd: () => "Dropped.",
            onDragCancel: () => "Moving cancelled.",
          },
        }}
      >
        <div className="flex min-w-0 flex-col gap-3">
          {rows.map((_, r) => (
            <RowBox key={r} row={r} editor={editor} unplaced={unplaced} />
          ))}
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            disabled={rows.length >= MAX_LAYOUT_ROWS}
            title={rows.length >= MAX_LAYOUT_ROWS ? `At most ${MAX_LAYOUT_ROWS} rows` : undefined}
            onClick={() => editor.set(addRow(rows))}
          >
            <PlusIcon />
            Add row
          </Button>
          <NotShown parts={unplaced} editor={editor} />
        </div>
        {/* On the body: Settings' dialog is a transformed, clipped box, which would offset and
            cut a fixed overlay drawn inside it. */}
        {createPortal(
          <DragOverlay dropAnimation={null}>
            {dragging ? (
              <span className="inline-flex rounded-md border bg-background px-2 py-1 text-sm shadow-md">
                {editor.partLabel(dragging)}
              </span>
            ) : null}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
    </FieldSet>
  );
}

function RowBox({ row, editor, unplaced }: { row: number; editor: Editor; unplaced: string[] }) {
  const { rows, kind, item, names } = editor;
  const r = rows[row]!;
  const [ruleOpen, setRuleOpen] = useState(false);
  const rules = useId();
  const isTitleRow = holdsTitle(rows, row, kind.title);
  const when = r.when ?? [];
  const setWhen = (next: Condition[]) => {
    const copy = [...rows];
    const { when: _, ...rest } = r;
    copy[row] = next.length > 0 ? { ...rest, when: next } : rest;
    editor.set(copy);
  };
  const name = `Row ${row + 1}`;
  const open = editor.open?.row === row ? editor.open : null;
  return (
    <section
      aria-label={name}
      className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 @container/row"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="text-sm font-medium">{name}</span>
        {isTitleRow ? (
          <span className="min-w-0 truncate text-sm text-muted-foreground">
            The title's row: always shown
          </span>
        ) : (
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={ruleOpen}
            aria-controls={rules}
            aria-label={`When ${name} shows: ${ruleText(when, item.subjects, names.labels)}`}
            className="min-w-0 flex-1 justify-start font-normal text-muted-foreground"
            onClick={() => setRuleOpen(!ruleOpen)}
          >
            <span className="truncate">{ruleText(when, item.subjects, names.labels)}</span>
            <ChevronDownIcon className={cn("transition-transform", ruleOpen && "rotate-180")} />
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="ms-auto"
              aria-label={`Actions for ${name}`}
            >
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={row === 0}
              onSelect={() => editor.set(moveRow(rows, row, -1))}
            >
              <ArrowUpIcon />
              Move up
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={row === rows.length - 1}
              onSelect={() => editor.set(moveRow(rows, row, 1))}
            >
              <ArrowDownIcon />
              Move down
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={isTitleRow}
              onSelect={() => editor.set(removeRow(rows, row, kind.title))}
            >
              <Trash2Icon />
              {isTitleRow ? "Remove row (it holds the title)" : "Remove row"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {ruleOpen && !isTitleRow && (
        <div id={rules} className="flex flex-col gap-2 rounded-md border px-2 py-2">
          <Conditions
            label={name}
            when={when}
            editor={editor}
            onChange={setWhen}
            add={when.length === 0 ? "Only when…" : "And…"}
          />
        </div>
      )}
      <div className="grid min-w-0 gap-2 @sm/row:grid-cols-3">
        {SLOTS.map((slot) => (
          <SlotBox key={slot} row={row} slot={slot} editor={editor} unplaced={unplaced} />
        ))}
      </div>
      {open && <ItemEditor at={open} editor={editor} />}
    </section>
  );
}

function useDrop(id: string, to: ItemSpot | null) {
  const drop = useDroppable({ id, data: { to } satisfies Target });
  return { ref: drop.setNodeRef, over: drop.isOver };
}

function SlotBox(props: { row: number; slot: Slot; editor: Editor; unplaced: string[] }) {
  const { row, slot, editor, unplaced } = props;
  const items = editor.rows[row]![slot];
  const end = useDrop(`end:${row}:${slot}`, { row, slot, index: items.length });
  const name = `Row ${row + 1}, ${SLOT_LABELS[slot]}`;
  return (
    <div
      role="group"
      aria-label={name}
      className="flex min-w-0 flex-col gap-1 rounded-md bg-muted/40 p-1.5"
    >
      <span className="px-1 text-xs text-muted-foreground">{SLOT_LABELS[slot]}</span>
      {items.length > 0 && (
        <ul className="flex flex-col gap-1">
          {items.map((it, i) => (
            <ItemChip
              // The part and which copy of it in this slot: a chip keeps its key while it moves.
              key={`${it.part}#${items.slice(0, i).filter((x) => x.part === it.part).length}`}
              at={{ row, slot, index: i }}
              item={it}
              editor={editor}
            />
          ))}
        </ul>
      )}
      <div
        ref={end.ref}
        className={cn(
          "flex min-h-7 flex-wrap items-center rounded-md border border-dashed border-transparent",
          items.length === 0 && "border-border",
          end.over && "border-ring bg-accent",
        )}
      >
        {unplaced.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="xs"
                className="text-muted-foreground"
                aria-label={`Add to ${name}`}
              >
                <PlusIcon />
                Add
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>Not shown</DropdownMenuLabel>
              {unplaced.map((part) => (
                <DropdownMenuItem
                  key={part}
                  onSelect={() =>
                    editor.set(
                      placeItem(editor.rows, newItem(part, editor.kind, editor.item.partTypes), {
                        row,
                        slot,
                        index: items.length,
                      }),
                    )
                  }
                >
                  {editor.partLabel(part)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          items.length === 0 && <span className="px-1 text-xs text-muted-foreground">Empty</span>
        )}
      </div>
    </div>
  );
}

/** What an item draws as, in words: its element and, when set, its tone. */
const looks = (item: LayoutItem) =>
  [ELEMENT_LABELS[item.element] ?? item.element, item.tone && item.tone !== "auto" && item.tone]
    .filter(Boolean)
    .join(" · ");

function ItemChip(props: { at: ItemSpot; item: LayoutItem; editor: Editor }) {
  const { at, item, editor } = props;
  const { rows, kind, names } = editor;
  const drag = useDraggable({
    id: `item:${at.row}:${at.slot}:${at.index}`,
    data: { from: at, part: item.part } satisfies Dragged,
  });
  const drop = useDrop(`before:${at.row}:${at.slot}:${at.index}`, at);
  const what = editor.partLabel(item.part);
  const isTitle = item.part === kind.title;
  const opened =
    editor.open?.row === at.row && editor.open.slot === at.slot && editor.open.index === at.index;
  const move = (to: ItemSpot | null) => editor.set(moveItem(rows, at, to, kind.title));
  const count = rows[at.row]![at.slot].length;
  return (
    <li
      ref={drop.ref}
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-md border bg-card py-0.5 pr-0.5 pl-0.5",
        drop.over && "border-t-2 border-t-ring",
        drag.isDragging && "opacity-50",
        opened && "ring-2 ring-ring",
      )}
    >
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
      <Button
        variant="ghost"
        size="xs"
        aria-expanded={opened}
        aria-label={`${what} in ${where(at)}: ${looks(item)}. Edit`}
        className="h-auto min-w-0 flex-1 flex-col items-start gap-0 px-1 py-0.5 font-normal"
        onClick={() => editor.setOpen(opened ? null : at)}
      >
        <span className="flex w-full min-w-0 items-center gap-1">
          <span className={cn("min-w-0 truncate text-sm", isTitle && "font-medium")}>{what}</span>
          {names.stale.has(item.part) && <Gone />}
        </span>
        <span className="w-full truncate text-start text-xs text-muted-foreground">
          {looks(item)}
          {item.when && item.when.length > 0 ? " · only when…" : ""}
        </span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${what} in ${where(at)}`}>
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={at.index === 0}
            onSelect={() => move({ ...at, index: at.index - 1 })}
          >
            <ArrowUpIcon />
            Move earlier
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={at.index === count - 1}
            onSelect={() => move({ ...at, index: at.index + 2 })}
          >
            <ArrowDownIcon />
            Move later
          </DropdownMenuItem>
          {rows.map((row, r) => (
            <DropdownMenuSub key={r}>
              <DropdownMenuSubTrigger>
                <ArrowRightIcon />
                Move to row {r + 1}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {SLOTS.filter((s) => r !== at.row || s !== at.slot).map((slot) => (
                  <DropdownMenuItem
                    key={slot}
                    // A slot shows a part once: a second copy there needs a when on both.
                    disabled={!fitsIn(rows, item, { row: r, slot, index: 0 })}
                    onSelect={() => move({ row: r, slot, index: row[slot].length })}
                  >
                    {SLOT_LABELS[slot]}
                    {!fitsIn(rows, item, { row: r, slot, index: 0 }) && " (has it)"}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))}
          {!isTitle && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => move(null)}>
                <EyeOffIcon />
                Remove
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

/** One choice of an item: a label, and a toggle group of its values. */
function Choose<V extends string>(props: {
  label: string;
  name: string;
  value: V;
  values: readonly V[];
  labels: Readonly<Record<V, ReactNode>>;
  onChange: (value: V) => void;
}) {
  const { label, name, value, values, labels, onChange } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-20 text-xs text-muted-foreground">{label}</span>
      <ToggleGroup
        type="single"
        size="sm"
        spacing={1}
        aria-label={`${name} ${label.toLowerCase()}`}
        value={value}
        onValueChange={(next) => next && onChange(next as V)}
        className="flex-wrap"
      >
        {values.map((v) => (
          <ToggleGroupItem key={v} value={v} className="px-2 text-xs">
            {labels[v]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

/** The opened item: what fits it only, and when it shows. */
function ItemEditor({ at, editor }: { at: ItemSpot; editor: Editor }) {
  const { rows, kind, item: customisation } = editor;
  const item = rows[at.row]?.[at.slot][at.index];
  if (!item) return null;
  const what = editor.partLabel(item.part);
  const name = `${what} in ${where(at)}`;
  const isTitle = item.part === kind.title;
  const allowed = elementsFor(kind, item.part, customisation.partTypes);
  const has = (o: LayoutOption) => supports(kind, item.part, item.element, o);
  // Keeps the editor open on the item it edits.
  const set = (next: LayoutItem) => {
    editor.set(setItem(rows, at, next));
    editor.setOpen(at);
  };
  const option = (o: LayoutOption | "priority", value: unknown, fallback: unknown) =>
    set(withOption(item, o, value === fallback ? undefined : value));
  const sizeDefault = isTitle ? "sm" : "xs";
  return (
    <section
      // Opened, it comes into view: under its row's boxes it may sit below the fold.
      ref={(el) => el?.scrollIntoView?.({ block: "nearest" })}
      aria-label={`Edit ${name}`}
      className="flex min-w-0 flex-col gap-2 rounded-md border bg-card px-3 py-2"
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Close ${name}`}
          onClick={() => editor.setOpen(null)}
        >
          <XIcon />
        </Button>
      </div>
      {allowed.length > 1 && (
        <Choose
          label="Element"
          name={name}
          value={allowed.includes(item.element) ? item.element : allowed[0]!}
          values={allowed}
          labels={ELEMENT_LABELS}
          onChange={(e) => set(withElement(item, e, kind))}
        />
      )}
      {has("size") && (
        <Choose
          label="Size"
          name={name}
          value={item.size ?? sizeDefault}
          values={SIZES}
          labels={SIZE_LABELS}
          onChange={(v) => option("size", v, sizeDefault)}
        />
      )}
      {has("weight") && (
        <Choose
          label="Weight"
          name={name}
          value={item.weight ?? "normal"}
          values={WEIGHTS}
          labels={WEIGHT_LABELS}
          onChange={(v) => option("weight", v, "normal")}
        />
      )}
      {has("tone") && (
        <Choose
          label="Tone"
          name={name}
          value={item.tone ?? "auto"}
          values={LAYOUT_TONES}
          labels={
            Object.fromEntries(
              LAYOUT_TONES.map((t) => [
                t,
                <span key={t} className={cn("rounded-sm px-1", LAYOUT_SWATCH[t])}>
                  {t === "auto" ? "Auto" : t}
                </span>,
              ]),
            ) as Record<LayoutTone, ReactNode>
          }
          onChange={(v) => option("tone", v, "auto")}
        />
      )}
      {has("style") && (
        <Choose
          label="Style"
          name={name}
          value={item.style ?? "soft"}
          values={BADGE_STYLES}
          labels={STYLE_LABELS}
          onChange={(v) => option("style", v, "soft")}
        />
      )}
      {has("lines") && (
        <Choose
          label="Lines"
          name={name}
          value={String(item.lines ?? 2) as "1" | "2"}
          values={["1", "2"] as const}
          labels={{ "1": "1", "2": "2" }}
          onChange={(v) => option("lines", Number(v), 2)}
        />
      )}
      {has("mono") && (
        <Toggle
          label="Monospace"
          name={name}
          checked={item.mono === true}
          onChange={(v) => option("mono", v, false)}
        />
      )}
      {has("label") && (
        <Toggle
          label="Show its name"
          name={name}
          checked={item.label === true}
          onChange={(v) => option("label", v, false)}
        />
      )}
      {!isTitle && (
        <Choose
          label="Priority"
          name={name}
          value={item.priority ?? "normal"}
          values={PRIORITIES}
          labels={PRIORITY_LABELS}
          onChange={(v) => option("priority", v, "normal")}
        />
      )}
      {!isTitle && (
        <Conditions
          label={name}
          when={item.when ?? []}
          editor={editor}
          add={(item.when ?? []).length === 0 ? "Only when…" : "And…"}
          onChange={(when) => set(withOption(item, "when", when.length > 0 ? when : undefined))}
        />
      )}
      {isTitle ? (
        <p className="text-xs text-muted-foreground">
          The title always shows, once: move it to any row or box.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          When space runs out, low priority shrinks and hides first; Keep never does.
        </p>
      )}
    </section>
  );
}

function Toggle(props: {
  label: string;
  name: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="w-20 text-xs text-muted-foreground">
        {props.label}
      </label>
      <Switch
        id={id}
        aria-label={`${props.name}: ${props.label.toLowerCase()}`}
        checked={props.checked}
        onCheckedChange={props.onChange}
      />
    </div>
  );
}

/** A `when`: condition rows that must all hold, and a button adding one. */
function Conditions(props: {
  label: string;
  when: Condition[];
  editor: Editor;
  add: string;
  onChange: (when: Condition[]) => void;
}) {
  const { label, when, editor, add, onChange } = props;
  const subjects = editor.item.subjects;
  return (
    <>
      {when.map((condition, j) => (
        <ConditionRow
          key={j}
          first={j === 0}
          label={`${label} condition ${j + 1}`}
          condition={condition}
          subjects={subjects}
          names={editor.names}
          onChange={(c) => onChange(when.map((x, k) => (k === j ? c : x)))}
          onRemove={() => onChange(when.filter((_, k) => k !== j))}
        />
      ))}
      {subjects.length > 0 && (
        <Button
          variant="ghost"
          size="xs"
          className="self-start text-muted-foreground"
          onClick={() => onChange([...when, fresh(subjects[0]!)])}
        >
          <PlusIcon />
          {add}
        </Button>
      )}
    </>
  );
}

/** The parts no row names: drag one into a box, or add it from its menu. */
function NotShown({ parts, editor }: { parts: string[]; editor: Editor }) {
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
          {editor.item.unplaced ?? "Parts here don't show. Drag one into a box to show it."}
        </span>
      </div>
      {parts.length === 0 ? (
        <p className="text-sm text-muted-foreground">Every part shows somewhere.</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {parts.map((part) => (
            <UnplacedPart key={part} part={part} editor={editor} />
          ))}
        </ul>
      )}
    </section>
  );
}

function UnplacedPart({ part, editor }: { part: string; editor: Editor }) {
  const drag = useDraggable({ id: `part:${part}`, data: { from: null, part } satisfies Dragged });
  const label = editor.partLabel(part);
  const add = (row: number, slot: Slot) =>
    editor.set(
      placeItem(editor.rows, newItem(part, editor.kind, editor.item.partTypes), {
        row,
        slot,
        index: editor.rows[row]![slot].length,
      }),
    );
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
          {editor.rows.map((row, r) => (
            <DropdownMenuSub key={r}>
              <DropdownMenuSubTrigger>Row {r + 1}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {SLOTS.map((slot) => (
                  <DropdownMenuItem key={slot} onSelect={() => add(r, slot)}>
                    {SLOT_LABELS[slot]}
                    {row[slot].length > 0 ? ` (${row[slot].length})` : ""}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
