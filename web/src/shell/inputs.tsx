// The inputs of core's customisation form shared by its record cards and the
// tree editor: a flat value (FlatInput), a filter (RulesInput), a colour, a
// number, and the names a pick offers (OffersContext).

import {
  TONE_CHOICES,
  type Condition,
  type FlatKind,
  type RecordField,
  type RulesWords,
  type Subject,
  type ToneChoice,
  type TryResult,
} from "@dev-hub/core/client";
import {
  Button,
  cn,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Input,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  Switch,
  ToggleGroup,
  ToggleGroupItem,
  ConditionChoice as Choice,
  ConditionRow,
  fresh,
  ConditionIconButton as Tiny,
  type ConditionNames as Names,
} from "@dev-hub/core/ui";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon, XIcon } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";

export const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
export const without = <T,>(list: readonly T[], at: number) => list.filter((_, i) => i !== at);
export const asList = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** What the inputs of one form read beside their value: each pick's names, the try verb's hints. */
export type Offers = {
  picks: Record<string, string[]>;
  labels: Record<string, string>;
  /** A pick's own labels, by its path: they win over `labels` for its values. */
  pickLabels?: Record<string, Record<string, string>>;
  hints: NonNullable<TryResult["hints"]>;
  suggestions: NonNullable<TryResult["suggestions"]>;
};
export const OffersContext = createContext<Offers & { tried: boolean }>({
  picks: {},
  labels: {},
  hints: {},
  suggestions: {},
  tried: false,
});

/**
 * A filter: rules, any one of which holding is enough, each a list of
 * conditions that must all hold (the condition rows the layout board uses).
 */
export function RulesInput(props: {
  label: string;
  /** What [[]] and [] are called, when the registration says. */
  words?: RulesWords;
  value: unknown;
  subjects: Subject[];
  names: Names;
  onChange: (value: Condition[][]) => void;
}) {
  const { label, words, subjects, names, onChange } = props;
  const rules = asList<unknown>(props.value).map((r) => asList<Condition>(r));
  const setRule = (i: number, rule: Condition[]) =>
    onChange(rules.map((r, k) => (k === i ? rule : r)));
  return (
    <>
      {rules.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {words?.never ?? "No rules: nothing is shown."}
        </p>
      ) : (
        <ol className="flex flex-col gap-2">
          {rules.map((rule, i) => {
            const where = `${label} rule ${i + 1}`;
            return (
              <li key={i} className="flex flex-col gap-2 rounded-md border bg-card px-2 py-1.5">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {i === 0 ? `Rule 1` : `Or rule ${i + 1}`}
                  </span>
                  {rule.length === 0 && (
                    <span className="text-sm">{words?.always ?? "Always"}</span>
                  )}
                  <span className="ms-auto">
                    <Tiny
                      label={`Remove ${where}`}
                      run={() => onChange(without(rules, i))}
                      icon={XIcon}
                    />
                  </span>
                </div>
                {rule.map((condition, j) => (
                  <ConditionRow
                    key={j}
                    first={j === 0}
                    label={`${where} condition ${j + 1}`}
                    condition={condition}
                    subjects={subjects}
                    names={names}
                    onChange={(c) =>
                      setRule(
                        i,
                        rule.map((x, k) => (k === j ? c : x)),
                      )
                    }
                    onRemove={() => setRule(i, without(rule, j))}
                  />
                ))}
                {subjects.length > 0 && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="self-start text-muted-foreground"
                    onClick={() => setRule(i, [...rule, fresh(subjects[0]!)])}
                  >
                    <PlusIcon />
                    {rule.length === 0 ? "Only when…" : "And…"}
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <Button
        variant="outline"
        size="xs"
        className="self-start"
        onClick={() => onChange([...rules, subjects.length > 0 ? [fresh(subjects[0]!)] : []])}
      >
        <PlusIcon />
        {rules.length === 0 ? "Add a rule" : "Or…"}
      </Button>
    </>
  );
}

export function FlatInput(props: {
  id?: string;
  kind: FlatKind;
  value: unknown;
  label: string;
  /** Where the value sits (`field`, or `field.key` in records), for its names and hints. */
  path: string;
  onChange: (value: unknown) => void;
}) {
  const { id, kind, value, label, path, onChange } = props;
  const offers = useContext(OffersContext);
  if (kind.kind === "pick") {
    return (
      <PickInput
        id={id}
        label={label}
        value={typeof value === "string" ? value : ""}
        names={offers.picks[path] ?? []}
        labels={{ ...offers.labels, ...offers.pickLabels?.[path] }}
        hints={offers.hints[path] ?? {}}
        onChange={onChange}
      />
    );
  }
  if (kind.kind === "enum" && kind.values.length === 1) {
    // One value only: nothing to choose, so it reads as text.
    return (
      <span id={id} className="flex h-7 items-center px-1 text-sm text-muted-foreground">
        {title(kind.values[0]!)}
      </span>
    );
  }
  // With a try verb, a text is always this input, so an answer that brings or drops
  // suggestions doesn't swap the input under someone typing.
  if (kind.kind === "text" && offers.tried) {
    return (
      <SuggestInput
        id={id}
        label={label}
        value={typeof value === "string" ? value : ""}
        suggestions={offers.suggestions[path] ?? []}
        onChange={onChange}
      />
    );
  }
  if (kind.kind === "tone") {
    return (
      <ToneSwatches
        id={id}
        label={label}
        name={kind.label ?? "Colour"}
        value={typeof value === "string" ? (value as ToneChoice) : ""}
        onChange={onChange}
      />
    );
  }
  if (kind.kind === "number") {
    return (
      <NumberInput
        id={id}
        label={label}
        min={kind.min}
        max={kind.max}
        value={typeof value === "number" ? value : kind.min}
        onChange={onChange}
      />
    );
  }
  if (kind.kind === "boolean") {
    return (
      <Switch
        id={id}
        aria-label={id ? undefined : label}
        checked={value === true}
        onCheckedChange={onChange}
      />
    );
  }
  if (kind.kind === "enum") {
    return (
      <Choice
        id={id}
        label={label}
        value={typeof value === "string" ? value : ""}
        options={kind.values}
        labels={kind.valueLabels}
        // In a records grid (no id of its own) it fills its column, so the rows line up.
        className={id ? undefined : "w-full"}
        onChange={onChange}
      />
    );
  }
  return (
    <Input
      id={id}
      aria-label={id ? undefined : label}
      className="h-7 text-sm"
      value={typeof value === "string" ? value : ""}
      maxLength={200}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * A small shadcn Select. A current value no longer offered stays listed,
 * marked gone; with nothing picked it shows `placeholder`.
 */
/**
 * A name from a list, as a shadcn Combobox (Popover + Command): each option
 * with its label, its name, and the try verb's hint (real values, what it
 * feeds); muted ones sit last. A current name no longer offered stays, marked gone.
 */
function PickInput(props: {
  id?: string;
  label: string;
  value: string;
  names: readonly string[];
  labels: Record<string, string>;
  hints: Record<string, { text: string; muted?: boolean }>;
  onChange: (value: string) => void;
}) {
  const { id, label, value, names, labels, hints, onChange } = props;
  const [open, setOpen] = useState(false);
  const gone = value !== "" && !names.includes(value);
  const ordered = [
    ...names.filter((n) => !hints[n]?.muted),
    ...names.filter((n) => hints[n]?.muted),
  ];
  const nameOf = (n: string) => labels[n] ?? n;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          variant="outline"
          size="sm"
          role="combobox"
          aria-expanded={open}
          aria-label={id ? undefined : label}
          aria-invalid={gone || undefined}
          className="h-7 w-full min-w-24 justify-between px-2 text-sm font-normal"
        >
          <span className={cn("truncate", !value && "text-muted-foreground")}>
            {value ? `${nameOf(value)}${gone ? " (gone)" : ""}` : "Choose…"}
          </span>
          <ChevronsUpDownIcon className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start">
        <Command>
          <CommandInput placeholder={`Find ${label.toLowerCase()}…`} />
          <CommandList>
            <CommandEmpty>Nothing matches.</CommandEmpty>
            <CommandGroup>
              {ordered.map((n) => {
                const hint = hints[n];
                return (
                  <CommandItem
                    key={n}
                    value={`${nameOf(n)} ${n} ${hint?.text ?? ""}`}
                    onSelect={() => {
                      onChange(n);
                      setOpen(false);
                    }}
                    className="items-start"
                  >
                    <CheckIcon
                      className={cn("mt-0.5", value === n ? "opacity-100" : "opacity-0")}
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="flex items-baseline gap-1.5">
                        <span className={cn(hint?.muted && "text-muted-foreground")}>
                          {nameOf(n)}
                        </span>
                        {labels[n] && <span className="text-xs text-muted-foreground">{n}</span>}
                      </span>
                      {hint && (
                        <span
                          className={cn(
                            "truncate text-xs text-muted-foreground",
                            hint.muted && "italic opacity-70",
                          )}
                        >
                          {hint.text}
                        </span>
                      )}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** A one-line text with values to pick while typing (the try verb's suggestions). */
function SuggestInput(props: {
  id?: string;
  label: string;
  value: string;
  suggestions: readonly string[];
  onChange: (value: string) => void;
}) {
  const { id, label, value, suggestions, onChange } = props;
  const [open, setOpen] = useState(false);
  const typed = value.trim().toLowerCase();
  const shown = suggestions
    .filter((s) => s !== value && s.toLowerCase().includes(typed))
    .slice(0, 8);
  return (
    <Popover open={open && shown.length > 0} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <Input
          id={id}
          aria-label={id ? undefined : label}
          className="h-7 text-sm"
          value={value}
          maxLength={200}
          autoComplete="off"
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-56 p-0"
        onOpenAutoFocus={(e) => e.preventDefault()}
        // Picking keeps the focus in the input, so its blur doesn't close the list first.
        onMouseDown={(e) => e.preventDefault()}
      >
        <Command>
          <CommandList>
            <CommandGroup heading="From the samples">
              {shown.map((s) => (
                <CommandItem
                  key={s}
                  value={s}
                  onSelect={() => {
                    onChange(s);
                    setOpen(false);
                  }}
                >
                  {s}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** A new record's value for a field: the first choice, the least number, no colour, no rules. */
export const blank = (kind: RecordField, picks: readonly string[] = []): unknown =>
  kind.kind === "boolean"
    ? false
    : kind.kind === "enum"
      ? (kind.values[0] ?? "")
      : kind.kind === "number"
        ? kind.min
        : kind.kind === "rules"
          ? []
          : kind.kind === "pick"
            ? (picks[0] ?? "")
            : "";

/**
 * A whole number: what is typed stays as typed while it isn't one (empty, say,
 * to type another), and the document takes it once it parses.
 */
export function NumberInput(props: {
  id?: string;
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const { id, label, min, max, value, onChange } = props;
  const [text, setText] = useState<string | null>(null);
  return (
    <Input
      id={id}
      type="number"
      inputMode="numeric"
      aria-label={id ? undefined : label}
      className="h-7 w-24 text-sm"
      min={min}
      max={max}
      step={1}
      value={text ?? String(value)}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isInteger(n)) onChange(n);
      }}
      onBlur={() => setText(null)}
    />
  );
}

/** A swatch class per colour: core's status tones and the accent (`--primary`). */
export const SWATCH: Record<ToneChoice, string> = {
  "": "border border-dashed border-muted-foreground bg-transparent",
  neutral: "bg-status-neutral",
  info: "bg-status-info",
  success: "bg-status-success",
  warning: "bg-status-warning",
  danger: "bg-status-danger",
  waiting: "bg-status-waiting",
  accent: "bg-primary",
};

/** A colour as swatches: none, core's six tones and the accent, each named. */
export function ToneSwatches(props: {
  id?: string;
  label: string;
  name: string;
  value: ToneChoice;
  onChange: (tone: ToneChoice) => void;
}) {
  const { id, label, name, value, onChange } = props;
  return (
    <ToggleGroup
      id={id}
      type="single"
      size="sm"
      spacing={1}
      aria-label={label}
      // "" is no colour; Radix reads "" as nothing pressed, so it goes by "none".
      value={value === "" ? "none" : value}
      onValueChange={(next) => next && onChange(next === "none" ? "" : (next as ToneChoice))}
      className="flex-wrap"
    >
      {TONE_CHOICES.map((tone) => {
        const word = tone === "" ? "none" : tone;
        return (
          <ToggleGroupItem
            key={word}
            value={word}
            aria-label={`${name}: ${word}`}
            title={word === "accent" ? "accent (the theme's)" : word}
            className="size-7 px-0"
          >
            <span className={cn("size-3.5 rounded-full", SWATCH[tone])} />
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}

/** The element's width, followed as it changes; 0 before it is measured (or with no layout). */
export function useWidth(element: HTMLElement | null): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return width;
}
