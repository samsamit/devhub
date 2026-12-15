// Enrichments in the browser (docs/specs/enrichment.md 7): a project's
// Enrichments part in its settings (Tickets group), where the person picks a
// Custom connection whose command fills fields and says which of its values
// goes into which field; and, on tickets' `tickets.ticket` outlet, each
// enrichment's last answer for the ticket with a Refresh. The fields
// themselves are tickets' to show, as any field. Verbs only (P4).

import {
  errorText,
  openSettings,
  useItemState,
  type ProjectSettingsPartProps,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertTitle,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldGroup,
  FieldLabel,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
  NativeSelect,
  NativeSelectOption,
  Skeleton,
  Spinner,
} from "@dev-hub/core/ui";
import { RefreshCwIcon, SparklesIcon } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { Connection, Enrichment } from "../contract.ts";
import {
  connectionsStore,
  fieldsOf,
  refreshTicket,
  removeEnrichment,
  retryConnectors,
  saveEnrichment,
  useConnectorsLoad,
  useEnriched,
  useEnrichments,
} from "./data.ts";
import { useNow } from "./forms.tsx";
import { ago, CONNECTORS_SETTINGS, ITEMS } from "./parts.tsx";

type ProjectField = { name: string; label: string; type: string };

/** The connections whose command fills fields. */
function useEnriching(): Connection[] {
  const state = useItemState(connectionsStore);
  return useMemo(
    () =>
      state.ids
        .map((id) => state.items.get(id))
        .filter((c): c is Connection => !!c && c.enriches !== null),
    [state],
  );
}

/** "Checked 45 tickets 3 min ago · 2 failed", or why it stopped. */
function statusText(e: Enrichment, now: number): string {
  if (e.error) return e.error;
  if (!e.checkedAt) return "Asking about the open tickets…";
  const n = e.tickets === 1 ? "1 ticket" : `${e.tickets} tickets`;
  return `Checked ${n} ${ago(e.checkedAt, now)}${e.failing > 0 ? ` · ${e.failing} failed` : ""}`;
}

export function ProjectEnrichments({ project }: ProjectSettingsPartProps) {
  const load = useConnectorsLoad();
  const enrichments = useEnrichments(project) ?? [];
  const enriching = useEnriching();
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading the enrichments">
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the enrichments</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={retryConnectors}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (editing !== undefined) {
    return (
      <EnrichmentForm
        project={project}
        connections={enriching}
        existing={enrichments.find((e) => e.connectionId === editing) ?? null}
        taken={enrichments.filter((e) => e.connectionId !== editing)}
        onDone={() => setEditing(undefined)}
      />
    );
  }
  const free = enriching.filter((c) => !enrichments.some((e) => e.connectionId === c.id));
  if (enrichments.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SparklesIcon />
          </EmptyMedia>
          <EmptyTitle>No fields filled by a command</EmptyTitle>
          <EmptyDescription>
            {enriching.length > 0
              ? "Let one of your commands fill some of this project's fields on each open ticket, such as links to its pages elsewhere."
              : "A Custom connection whose command answers enrich can fill fields on each ticket. Add one in Settings, Data connectors first."}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {enriching.length > 0 ? (
            <Button size="sm" onClick={() => setEditing(null)}>
              Fill fields from a command
            </Button>
          ) : (
            <Button size="sm" onClick={() => openSettings(CONNECTORS_SETTINGS, ITEMS.add)}>
              Add a connection
            </Button>
          )}
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {enrichments.map((e) => (
        <EnrichmentRow key={e.id} enrichment={e} onChange={() => setEditing(e.connectionId)} />
      ))}
      {free.length > 0 && (
        <Button size="sm" variant="outline" className="self-start" onClick={() => setEditing(null)}>
          Fill fields from another command
        </Button>
      )}
    </div>
  );
}

function EnrichmentRow({
  enrichment: e,
  onChange,
}: {
  enrichment: Enrichment;
  onChange: () => void;
}) {
  const now = useNow();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const mapping = e.fields
    .filter((f) => f.field !== null)
    .map((f) => `${f.label} → ${f.field}`)
    .join(", ");
  const remove = () => {
    setBusy(true);
    setError(undefined);
    removeEnrichment(e.projectId, e.connectionId).then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <Item variant="outline" className="items-start">
      <ItemContent className="min-w-0">
        <ItemTitle>{e.label}</ItemTitle>
        <ItemDescription className="truncate" title={mapping}>
          {mapping}
        </ItemDescription>
        <p
          className={
            e.error || e.failing > 0
              ? "text-xs text-status-danger"
              : "text-xs text-muted-foreground"
          }
        >
          {e.error ? `Stopped: ${e.error}` : statusText(e, now)}
          {!e.error && ` · every ${e.intervalMinutes} min`}
        </p>
        {error && (
          <p role="alert" className="text-xs text-status-danger">
            {error}
          </p>
        )}
      </ItemContent>
      <ItemActions>
        <Button size="sm" variant="outline" onClick={onChange}>
          Change
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(true)}>
          {busy && <Spinner />}
          Remove…
        </Button>
      </ItemActions>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop filling fields from {e.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its command isn't asked again. The fields keep the values they have now and become
              ordinary fields you can edit.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>Stop filling</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Item>
  );
}

function EnrichmentForm(props: {
  project: string;
  connections: Connection[];
  existing: Enrichment | null;
  taken: Enrichment[];
  onDone: () => void;
}) {
  const { project, existing } = props;
  const choices = props.connections.filter(
    (c) => c.id === existing?.connectionId || !props.taken.some((t) => t.connectionId === c.id),
  );
  const [connectionId, setConnectionId] = useState(existing?.connectionId ?? choices[0]?.id ?? "");
  const connection = choices.find((c) => c.id === connectionId);
  const [fields, setFields] = useState<ProjectField[] | null>(null);
  const [loadError, setLoadError] = useState<string>();
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries((existing?.fields ?? []).map((f) => [f.name, f.field ?? ""])),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    fieldsOf(project).then(
      (f) => live && setFields(f),
      (err: unknown) => live && setLoadError(errorText(err)),
    );
    return () => {
      live = false;
    };
  }, [project]);
  // Fields another enrichment of the project fills can't be picked here.
  const filled = useMemo(
    () => new Set(props.taken.flatMap((t) => t.fields.map((f) => f.field).filter(Boolean))),
    [props.taken],
  );
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!connection?.enriches) return;
    setBusy(true);
    setError(undefined);
    const mapping = Object.fromEntries(
      connection.enriches.map((v) => [v.name, draft[v.name] ? draft[v.name]! : null]),
    );
    saveEnrichment({ projectId: project, connectionId, fields: mapping }).then(
      () => {
        setBusy(false);
        props.onDone();
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-4 rounded-md border p-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="enrich-connection">Command</FieldLabel>
          <NativeSelect
            id="enrich-connection"
            size="sm"
            value={connectionId}
            disabled={existing !== null}
            onChange={(e) => setConnectionId(e.target.value)}
          >
            {choices.map((c) => (
              <NativeSelectOption key={c.id} value={c.id}>
                {c.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {loadError ? (
          <p role="alert" className="text-sm text-status-danger">
            {loadError}
          </p>
        ) : !fields ? (
          <Skeleton className="h-16 w-full" />
        ) : (
          (connection?.enriches ?? []).map((v) => (
            <Field key={v.name} orientation="horizontal">
              <FieldLabel htmlFor={`enrich-${v.name}`} className="w-32 shrink-0">
                {v.label}
              </FieldLabel>
              <NativeSelect
                id={`enrich-${v.name}`}
                size="sm"
                value={draft[v.name] ?? ""}
                onChange={(e) => setDraft({ ...draft, [v.name]: e.target.value })}
              >
                <NativeSelectOption value="">Not used</NativeSelectOption>
                {fields
                  .filter((f) => !filled.has(f.name))
                  .map((f) => (
                    <NativeSelectOption key={f.name} value={f.name}>
                      {f.label}
                    </NativeSelectOption>
                  ))}
              </NativeSelect>
            </Field>
          ))
        )}
      </FieldGroup>
      <p className="text-xs text-muted-foreground">
        The command is asked about each open ticket now and then every{" "}
        {connection?.intervalMinutes ?? 5} minutes. The fields it fills become read-only.
      </p>
      {error && (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !connection || !fields}>
          {busy && <Spinner />}
          Save
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={props.onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** On a ticket's page: each enrichment's last answer for it, and Refresh. */
export function EnrichedLine({ id }: { id: string }) {
  useConnectorsLoad();
  const answers = useEnriched(id);
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!answers || answers.statuses.length === 0) return null;
  const refresh = () => {
    setBusy(true);
    setError(undefined);
    refreshTicket(answers.projectId, id).then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {answers.statuses.map((s) => (
        <span
          key={s.enrichmentId}
          className={s.error ? "min-w-0 truncate text-status-danger" : "text-muted-foreground"}
          title={s.checkedAt ? new Date(s.checkedAt).toLocaleString() : undefined}
        >
          <span className={s.error ? "font-medium" : "font-medium text-foreground"}>{s.label}</span>
          {" · "}
          {s.error
            ? `failed: ${s.error}`
            : s.checkedAt
              ? `checked ${ago(s.checkedAt, now)}`
              : "not asked yet"}
        </span>
      ))}
      <Button variant="ghost" size="xs" disabled={busy} onClick={refresh}>
        {busy ? <Spinner /> : <RefreshCwIcon />}
        Refresh
      </Button>
      {error && (
        <span role="alert" className="text-status-danger">
          {error}
        </span>
      )}
    </div>
  );
}
