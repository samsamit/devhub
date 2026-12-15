// The condition rows of core's generic form (P8): a subject, an operator its
// type allows and a value, shared by every editor of conditions (the shell's
// customisation form and layout editor, the triggers feature); with the small
// controls they use.

import { OPERATORS, type Condition, type Subject } from "../../customisation.ts";
import { Badge } from "../components/badge.tsx";
import { Button } from "../components/button.tsx";
import { Input } from "../components/input.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select.tsx";
import { cn } from "../lib/utils.ts";
import { XIcon } from "lucide-react";
import type { ComponentType } from "react";

/** What the inputs need to name things: labels for names read from records, and gone names. */
export type Names = { labels: Record<string, string>; stale: ReadonlySet<string> };

export const Gone = () => (
  <Badge variant="outline" className="bg-status-warning-soft text-status-warning">
    gone
  </Badge>
);

export function Choice(props: {
  id?: string;
  label: string;
  value: string;
  options: readonly string[];
  labels?: Record<string, string>;
  placeholder?: string;
  className?: string;
  onChange: (value: string) => void;
}) {
  const { id, label, value, options, labels = {}, placeholder, className, onChange } = props;
  const gone = value !== "" && !options.includes(value);
  return (
    // Radix reads "" as nothing chosen (the placeholder), staying controlled.
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        id={id}
        size="sm"
        // Never narrower than its value, e.g. in a records grid on a phone.
        className={cn("min-w-20", className)}
        aria-label={id ? undefined : label}
        aria-invalid={gone || undefined}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {gone && <SelectItem value={value}>{`${value} (gone)`}</SelectItem>}
        {options.map((o) => (
          <SelectItem key={o} value={o}>
            {labels[o] ?? o}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function Tiny(props: {
  label: string;
  run: () => void;
  icon: ComponentType;
  off?: boolean;
}) {
  const { label, run, icon: Icon, off } = props;
  return (
    <Button variant="ghost" size="icon-xs" aria-label={label} disabled={off} onClick={run}>
      <Icon />
    </Button>
  );
}

// --- Conditions ----------------------------------------------------------------

/** The operator select's values: `empty: false` reads as "has a value". */
type Op = "is" | "not" | "empty" | "filled";
const OP_LABELS: Record<Op, string> = {
  is: "is",
  not: "is not",
  empty: "is empty",
  filled: "has a value",
};
const opsFor = (subject: Subject | undefined): Op[] =>
  subject
    ? OPERATORS[subject.type].flatMap((op): Op[] => (op === "empty" ? ["empty", "filled"] : [op]))
    : [];
const opOf = (c: Condition): Op =>
  "is" in c ? "is" : "not" in c ? "not" : c.empty ? "empty" : "filled";
const valueOf = (c: Condition) => ("is" in c ? c.is : "not" in c ? c.not : "");

function withOp(on: string, op: Op, value: string): Condition {
  if (op === "empty" || op === "filled") return { on, empty: op === "empty" };
  return op === "is" ? { on, is: value } : { on, not: value };
}

export function fresh(subject: Subject): Condition {
  const op = opsFor(subject)[0]!;
  return withOp(subject.name, op, subject.values?.[0] ?? "");
}

export function ConditionRow(props: {
  first: boolean;
  label: string;
  condition: Condition;
  subjects: Subject[];
  names: Names;
  onChange: (c: Condition) => void;
  onRemove: () => void;
}) {
  const { first, label, condition, subjects, names, onChange, onRemove } = props;
  const subject = subjects.find((s) => s.name === condition.on);
  const op = opOf(condition);
  const ops = opsFor(subject);
  const value = valueOf(condition);
  const subjectLabels = Object.fromEntries(
    subjects.map((s) => [s.name, s.label ?? names.labels[s.name] ?? s.name]),
  );
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="w-20 text-xs text-muted-foreground">{first ? "Only when" : "and"}</span>
      <Choice
        label={`${label} subject`}
        value={condition.on}
        options={subjects.map((s) => s.name)}
        labels={subjectLabels}
        onChange={(on) => onChange(fresh(subjects.find((s) => s.name === on)!))}
      />
      <Choice
        label={`${label} operator`}
        value={ops.includes(op) ? op : ""}
        placeholder={ops.includes(op) ? undefined : OP_LABELS[op]}
        options={ops}
        labels={OP_LABELS}
        onChange={(next) =>
          onChange(withOp(condition.on, next as Op, value || (subject?.values?.[0] ?? "")))
        }
      />
      {(op === "is" || op === "not") &&
        (subject?.values ? (
          <Choice
            label={`${label} value`}
            value={value}
            options={subject.values}
            onChange={(v) => onChange(withOp(condition.on, op, v))}
          />
        ) : (
          <Input
            aria-label={`${label} value`}
            className="h-7 w-40"
            value={value}
            onChange={(e) => onChange(withOp(condition.on, op, e.target.value))}
          />
        ))}
      {(names.stale.has(condition.on) || names.stale.has(value.trim())) && <Gone />}
      <Tiny label={`Remove ${label}`} run={onRemove} icon={XIcon} />
    </div>
  );
}
