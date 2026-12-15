// What the Data connectors page and a project's Ticket source part share:
// a form control drawn from one setup or rule field (connectors.md 13.1), the
// setup form made of them (the secret never filled back in), the entry rule's
// fields, the unlink confirm, and small helpers. They act through the
// connectors verbs only (P4).

import { errorText } from "@dev-hub/core/client";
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
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Switch,
  Textarea,
} from "@dev-hub/core/ui";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Connection, Field as SetupField, Kind, Link, Target } from "../contract.ts";
import { addConnection, editConnection, unlink, type Rule, type Values } from "./data.ts";

export type Run = (action: Promise<unknown>) => void;

export function useRun(): [string | undefined, Run] {
  const [error, setError] = useState<string>();
  return [
    error,
    (action) => {
      setError(undefined);
      action.catch((e: unknown) => setError(errorText(e)));
    },
  ];
}

/** The time, refreshed every 15 seconds while the page shows, so "40 s ago" stays true. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-status-danger">
      {children}
    </p>
  );
}

// ---- One field ------------------------------------------------------------------

/** A form's draft: an argument list is held as its text, one argument per line. */
export type Draft = Record<string, string | boolean>;

const isEmpty = (v: string | boolean | undefined) => v === undefined || v === "";

/** A connection's stored values as a draft of its form. */
export function toDraft(fields: readonly SetupField[], values: Values): Draft {
  const out: Draft = {};
  for (const f of fields) {
    const v = values[f.name];
    if (v === undefined) continue;
    out[f.name] = Array.isArray(v) ? v.join("\n") : v;
  }
  return out;
}

/** A draft as the verbs take it: strings trimmed, an argument list split by line, empty ones left out. */
export function fromDraft(fields: readonly SetupField[], draft: Draft): Values {
  const out: Values = {};
  for (const f of fields) {
    const v = draft[f.name];
    if (f.type === "secret" || isEmpty(v)) continue;
    if (typeof v === "boolean") out[f.name] = v;
    else if (f.type === "args") {
      const args = v!.split("\n").filter((a) => a.trim() !== "");
      if (args.length > 0) out[f.name] = args;
    } else if (v!.trim() !== "") out[f.name] = v!.trim();
  }
  return out;
}

/** A rule's draft with its required choices on their first value, as the form starts it. */
export function ruleDraft(fields: readonly SetupField[], rule: Rule = {}): Rule {
  const out: Rule = { ...rule };
  for (const f of fields) {
    if (isEmpty(out[f.name]) && f.required && f.type === "choice" && f.choices?.[0]) {
      out[f.name] = f.choices[0].value;
    }
  }
  return out;
}

/** The control a field's type asks for (13.1): text, a password, a choice, a switch, a path, arguments. */
export function FieldControl(props: {
  field: SetupField;
  id: string;
  value: string | boolean | undefined;
  onChange: (value: string | boolean) => void;
}) {
  const { field: f, id, value, onChange } = props;
  const text = typeof value === "string" ? value : "";
  const kept =
    f.type === "secret"
      ? "dev-hub keeps it in your system's secret store and never shows it again."
      : "";
  const help = (f.help || kept) && (
    <FieldDescription>{[f.help, kept].filter(Boolean).join(" ")}</FieldDescription>
  );
  if (f.type === "boolean") {
    return (
      <Field orientation="horizontal">
        <Switch id={id} checked={value === true} onCheckedChange={onChange} />
        <FieldLabel htmlFor={id} className="font-normal">
          {f.label}
        </FieldLabel>
        {help}
      </Field>
    );
  }
  const label = `${f.label}${f.required || /\(optional\)/i.test(f.label) ? "" : " (optional)"}`;
  let control: ReactNode;
  if (f.type === "choice") {
    control = (
      <Select value={text} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder={f.required ? "Choose" : "Default"} />
        </SelectTrigger>
        <SelectContent>
          {(f.choices ?? []).map((c) => (
            <SelectItem key={c.value} value={c.value}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  } else if (f.type === "args") {
    control = (
      <Textarea
        id={id}
        rows={3}
        spellCheck={false}
        className="font-mono"
        value={text}
        onChange={(e) => onChange(e.target.value)}
        placeholder="One argument per line"
      />
    );
  } else {
    control = (
      <Input
        id={id}
        type={f.type === "secret" ? "password" : "text"}
        autoComplete="off"
        spellCheck={f.type === "text"}
        className={f.type === "path" ? "font-mono" : undefined}
        title={f.type === "path" && text ? text : undefined}
        value={text}
        onChange={(e) => onChange(e.target.value)}
        placeholder={f.type === "path" ? "/full/path/to/the/command" : undefined}
      />
    );
  }
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {control}
      {f.type === "path" && text.startsWith("/") && (
        <p className="font-mono text-xs break-all text-muted-foreground">{text}</p>
      )}
      {help}
    </Field>
  );
}

// ---- The setup form -------------------------------------------------------------

export type Saved = { connection: Connection; targets?: Target[] };

/**
 * A kind's setup form, drawn from its fields, with an optional name. Adding
 * runs connectors.add (which checks with the source first and keeps nothing
 * on a refusal); editing (`connection` given) runs connectors.edit and leaves
 * the secret out: "Replace the key" is its own form.
 */
export function SetupForm(props: {
  kind: Kind;
  connection?: Connection;
  onSaved: (out: Saved) => void;
  onCancel: () => void;
}) {
  const { kind, connection: c } = props;
  const fields = c ? kind.setup.filter((f) => f.type !== "secret") : kind.setup;
  const [label, setLabel] = useState(c?.label ?? "");
  const [draft, setDraft] = useState<Draft>(() => (c ? toDraft(fields, c.values) : {}));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const missing = fields.some((f) => f.required && f.type !== "boolean" && isEmpty(draft[f.name]));
  const secretField = fields.find((f) => f.type === "secret");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const values = fromDraft(fields, draft);
      const name = label.trim() || undefined;
      const secret = secretField && String(draft[secretField.name] ?? "").trim();
      props.onSaved(
        c
          ? { connection: await editConnection(c.id, { ...(name ? { label: name } : {}), values }) }
          : await addConnection({
              kind: kind.kind,
              ...(name ? { label: name } : {}),
              values,
              ...(secret ? { secret } : {}),
            }),
      );
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
      <FieldGroup>
        {fields.map((f) => (
          <FieldControl
            key={f.name}
            field={f}
            id={`setup-${f.name}`}
            value={draft[f.name]}
            onChange={(v) => setDraft((d) => ({ ...d, [f.name]: v }))}
          />
        ))}
        <Field>
          <FieldLabel htmlFor="setup-label">Name (optional)</FieldLabel>
          <Input
            id="setup-label"
            value={label}
            maxLength={100}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={c ? c.label : `The source's own, or ${kind.label}`}
          />
          <FieldDescription>Lists show it as “name · {kind.label}”.</FieldDescription>
        </Field>
      </FieldGroup>
      {error && <Problem>{error}</Problem>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || missing}>
          {busy && <Spinner />}
          Test and save
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** The entry rule's fields, drawn from the connection's `rule`. */
export function RuleFields(props: {
  fields: readonly SetupField[];
  rule: Rule;
  onChange: (rule: Rule) => void;
}) {
  const { fields, rule, onChange } = props;
  return fields.map((f) => (
    <FieldControl
      key={f.name}
      field={f}
      id={`rule-${f.name}`}
      value={rule[f.name]}
      onChange={(v) => onChange({ ...rule, [f.name]: v })}
    />
  ));
}

/** A rule as connectors.link and connectors.configure take it: trimmed, empty ones left out. */
export function cleanRule(rule: Rule): Rule {
  const out: Rule = {};
  for (const [name, v] of Object.entries(rule)) {
    const value = typeof v === "string" ? v.trim() : v;
    if (value !== "") out[name] = value;
  }
  return out;
}

export function UnlinkDialog(props: {
  link: Link;
  name: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onError: (message: string) => void;
}) {
  const l = props.link;
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog open={props.open} onOpenChange={(open) => !busy && props.onOpenChange(open)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Stop syncing {props.name ?? "this project"} with {l.label}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Its {l.tickets} synced ticket{l.tickets === 1 ? "" : "s"} stay, with their keys,
            sessions and rooms, and are edited in dev-hub from then on. Nothing is deleted here or
            in {l.label}. The connection stays. Linking {l.targetKey} again puts them back in step,
            and {l.label} then replaces their title, state and the fields its mapping fills.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep syncing</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(e) => {
              // Open until it is done: a sync under way finishes first.
              e.preventDefault();
              setBusy(true);
              unlink(l.projectId).then(
                () => {
                  setBusy(false);
                  props.onOpenChange(false);
                },
                (err: unknown) => {
                  setBusy(false);
                  props.onOpenChange(false);
                  props.onError(errorText(err));
                },
              );
            }}
          >
            {busy && <Spinner />}
            Unlink
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
