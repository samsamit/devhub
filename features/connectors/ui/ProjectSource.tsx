// A project's Ticket source part in its settings (Tickets group,
// docs/specs/connectors.md 13.2): linking it to one target of a connection
// step by step (the entry rule drawn from the connection's rule fields, the
// target's states, the agents switch, the re-attach warning); once linked,
// the link's row (target, rule in words, status, Test, Sync now, Change,
// Unlink…), the undo of the last mapping change, the states the project
// lacks, a way to the field mapping (core's form) and the agents switch. It
// acts through the connectors verbs only (P4) and reads its own link (D13).

import {
  errorText,
  openSettings,
  useIds,
  useUnsavedSettings,
  type ProjectSettingsPartProps,
  type TryResult,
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
  Checkbox,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
  Switch,
} from "@dev-hub/core/ui";
import {
  ArrowRightIcon,
  FlaskConicalIcon,
  HistoryIcon,
  PencilIcon,
  PlugIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  UnplugIcon,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type { Link, Target } from "../contract.ts";
import {
  adoptTargetStates,
  configure,
  connectionsStore,
  detachedOf,
  linkProject,
  retryConnectors,
  syncNow,
  targetsOf,
  testLink,
  undoMapping,
  useConnection,
  useConnectorsLoad,
  useLink,
  useProjectName,
  type Rule,
} from "./data.ts";
import { cleanRule, Problem, RuleFields, ruleDraft, UnlinkDialog, useNow } from "./forms.tsx";
import {
  ago,
  CONNECTORS_SETTINGS,
  ITEMS,
  KindMark,
  MAPPING_PART,
  openProjectSource,
  ruleText,
  statusOf,
} from "./parts.tsx";

export function ProjectSource({ project }: ProjectSettingsPartProps) {
  const load = useConnectorsLoad();
  const link = useLink(project);
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading the ticket source">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the ticket source</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={retryConnectors}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return link ? (
    <LinkView key={project} link={link} />
  ) : (
    <NotLinked key={project} project={project} />
  );
}

// ---- Not linked ---------------------------------------------------------------------

function NotLinked({ project }: { project: string }) {
  const connections = useIds(connectionsStore);
  const [linking, setLinking] = useState(false);
  if (linking && connections.length > 0) {
    return <LinkForm project={project} onCancel={() => setLinking(false)} />;
  }
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PlugIcon />
        </EmptyMedia>
        <EmptyTitle>This project's tickets have no source</EmptyTitle>
        <EmptyDescription>
          {connections.length > 0
            ? "Link it to one target of a connection (a Linear team, or what your command lists): its open records show as the project's tickets, kept in step."
            : "Add a connection in Settings, Data connectors first (a Linear workspace, or your own command), then link the project to it here."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {connections.length > 0 ? (
          <Button size="sm" onClick={() => setLinking(true)}>
            Link a source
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

type Targets =
  | { state: "loading" }
  | { state: "ready"; targets: Target[] }
  | { state: "error"; message: string };

function LinkForm({ project, onCancel }: { project: string; onCancel: () => void }) {
  const connections = useIds(connectionsStore);
  const [connectionId, setConnectionId] = useState(connections[0] ?? "");
  const conn = useConnection(connectionId);
  const [targets, setTargets] = useState<Targets>({ state: "loading" });
  const [targetId, setTargetId] = useState("");
  const [rule, setRule] = useState<Rule>(() => ruleDraft(conn?.rule ?? []));
  const [useStates, setUseStates] = useState(true);
  const [agentsWrite, setAgentsWrite] = useState(false);
  const [detached, setDetached] = useState<Record<string, number>>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useUnsavedSettings(targetId !== "");

  useEffect(() => {
    let live = true;
    detachedOf(project).then(
      (d) => live && setDetached(d),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [project]);

  useEffect(() => {
    let live = true;
    setTargets({ state: "loading" });
    targetsOf(connectionId).then(
      (t) => live && setTargets({ state: "ready", targets: t }),
      (e: unknown) => live && setTargets({ state: "error", message: errorText(e) }),
    );
    return () => {
      live = false;
    };
  }, [connectionId]);

  const list = targets.state === "ready" ? targets.targets : [];
  const target = list.find((t) => t.id === targetId) ?? (list.length === 1 ? list[0] : undefined);
  const reattach = target ? (detached[target.key] ?? 0) : 0;
  const label = conn?.kindLabel ?? "the source";
  const writes = conn !== undefined && conn.canWrite !== false && conn.writes.length > 0;
  const run = async () => {
    if (!target) return;
    setBusy(true);
    setError(undefined);
    try {
      await linkProject({
        projectId: project,
        connectionId,
        target: target.id,
        rule: cleanRule(rule),
        agentsWrite: writes && agentsWrite,
      });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
      return;
    }
    // Linked: the part shows the link from here on. If the states step fails, it lists the
    // states the project lacks with the same button, so nothing is lost.
    if (useStates) await adoptTargetStates(project, target.states).catch(() => undefined);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (reattach > 0) setConfirming(true);
    else void run();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <h4 className="text-sm font-medium">Link this project to a ticket source</h4>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="source-connection">1. Connection</FieldLabel>
          <Select
            value={connectionId}
            onValueChange={(value) => {
              setConnectionId(value);
              setTargetId("");
              setRule(ruleDraft(connectionsStore.getState().items.get(value)?.rule ?? []));
            }}
          >
            <SelectTrigger id="source-connection" className="w-full">
              <SelectValue placeholder="Choose a connection" />
            </SelectTrigger>
            <SelectContent>
              {connections.map((id) => (
                <ConnectionOption key={id} id={id} />
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>
            Another one is added in{" "}
            <Button
              type="button"
              variant="link"
              className="h-auto p-0 text-xs"
              onClick={() => openSettings(CONNECTORS_SETTINGS, ITEMS.add)}
            >
              Settings, Data connectors
            </Button>
            .
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="source-target">2. What it follows</FieldLabel>
          {targets.state === "loading" ? (
            <Skeleton className="h-9 w-full" />
          ) : targets.state === "error" ? (
            <Problem>{targets.message}</Problem>
          ) : (
            <Select value={target?.id ?? ""} onValueChange={setTargetId}>
              <SelectTrigger id="source-target" className="w-full">
                <SelectValue placeholder="Choose a target" />
              </SelectTrigger>
              <SelectContent>
                {list.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.key === t.name ? t.name : `${t.key} · ${t.name}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {targets.state === "ready" && list.length === 0 && (
            <FieldDescription>
              The connection lists nothing to follow. A key limited to some teams lists only those.
            </FieldDescription>
          )}
        </Field>
        {target && conn && (
          <>
            {conn.rule.length > 0 && (
              <FieldSet>
                <FieldLegend variant="label">3. Which records come in</FieldLegend>
                <FieldDescription>
                  Open records only. One that came in stays, whatever changes later.
                </FieldDescription>
                <FieldGroup>
                  <RuleFields fields={conn.rule} rule={rule} onChange={setRule} />
                </FieldGroup>
              </FieldSet>
            )}
            <Field>
              <FieldLabel>4. States</FieldLabel>
              <FieldDescription>
                A synced ticket's state is the project's state named like {label}'s (In Review is
                in_review); the field mapping can map others. {target.key}'s states:{" "}
                <span className="font-mono text-foreground">
                  {target.states.map((s) => s.slug).join(", ") || "none"}
                </span>
                .
              </FieldDescription>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="source-states"
                  checked={useStates}
                  onCheckedChange={(v) => setUseStates(v === true)}
                />
                <Label htmlFor="source-states" className="font-normal">
                  Use {target.key}'s states for this project
                </Label>
              </div>
            </Field>
            {writes && (
              <Field orientation="horizontal">
                <Switch id="source-agents" checked={agentsWrite} onCheckedChange={setAgentsWrite} />
                <FieldLabel htmlFor="source-agents" className="font-normal">
                  5. Agents may write to {label}
                </FieldLabel>
              </Field>
            )}
            {reattach > 0 && (
              <Alert>
                <TriangleAlertIcon />
                <AlertTitle>
                  {reattach} ticket{reattach === 1 ? "" : "s"} from {target.key} come back in step
                </AlertTitle>
                <AlertDescription>
                  They were detached from {label}. Linking puts them back in step: their title,
                  state and the fields the mapping fills become {label}'s again. What was edited
                  here since is kept on each ticket as an unsent edit, to send or drop.
                </AlertDescription>
              </Alert>
            )}
          </>
        )}
      </FieldGroup>
      {error && <Problem>{error}</Problem>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !target}>
          {busy && <Spinner />}
          Link
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Bring {reattach} detached ticket{reattach === 1 ? "" : "s"} back in step?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Their title, state and the fields the mapping fills become {target?.key}'s again. What
              was edited here since they were detached is kept as unsent edits on each ticket, to
              send to {label} or drop.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void run()}>Link</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

function ConnectionOption({ id }: { id: string }) {
  const c = useConnection(id);
  return (
    <SelectItem value={id}>{c ? `${c.label} · ${c.kindLabel} (${c.account})` : id}</SelectItem>
  );
}

// ---- Linked ---------------------------------------------------------------------------

function LinkView({ link: l }: { link: Link }) {
  const projectId = l.projectId;
  const name = useProjectName(projectId);
  const conn = useConnection(l.connectionId);
  const now = useNow();
  const [rule, setRule] = useState<Rule | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [tested, setTested] = useState<TryResult>();
  useUnsavedSettings(rule !== null);
  const act = (what: string, action: () => Promise<unknown>) => {
    setBusy(what);
    setError(undefined);
    action()
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(undefined));
  };
  const status = statusOf(l, now);
  const fields = conn?.rule ?? [];
  // A Custom command acts as no one: its account is what it reads.
  const as = conn?.hasSecret ? ` as ${conn.account}` : "";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Item variant="outline" size="sm" className="items-start">
          <ItemMedia variant="icon">
            <KindMark kind={l.kind} />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="max-w-full">
              <span className="truncate" title={`${l.targetKey} · ${l.targetName}`}>
                {l.targetKey} · {l.targetName}
              </span>
            </ItemTitle>
            <ItemDescription className="truncate">
              In {l.connectionLabel} · {ruleText(fields, l.rule)}, open records
            </ItemDescription>
            <p
              className={cn("text-xs", status.ok ? "text-muted-foreground" : "text-status-warning")}
            >
              {status.ok ? status.detail : `${status.label}: ${status.detail}`}
            </p>
            {l.note && <p className="text-xs text-status-warning">{l.note}</p>}
          </ItemContent>
          <ItemActions className="flex-wrap">
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== undefined}
              onClick={() =>
                act("test", async () => {
                  setTested(undefined);
                  setTested(await testLink(projectId));
                })
              }
            >
              {busy === "test" ? <Spinner /> : <FlaskConicalIcon />}
              Test
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== undefined}
              onClick={() => act("sync", () => syncNow(projectId))}
            >
              {busy === "sync" ? <Spinner /> : <RefreshCwIcon />}
              Sync now
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={fields.length === 0}
              title={fields.length === 0 ? "Its connection has no entry rule" : undefined}
              onClick={() => setRule(rule ? null : ruleDraft(fields, l.rule))}
            >
              <PencilIcon />
              Change
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
              <UnplugIcon />
              Unlink…
            </Button>
          </ItemActions>
        </Item>
        {status.action === "key" && (
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => openSettings(CONNECTORS_SETTINGS, ITEMS.key(l.connectionId))}
            >
              Replace the key
            </Button>
          </div>
        )}
        {tested && <TestResult result={tested} />}
      </div>
      {error && <Problem>{error}</Problem>}
      {rule && (
        <form
          className="flex flex-col gap-4 rounded-lg border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            act("rule", async () => {
              await configure(projectId, { rule: cleanRule(rule) });
              setRule(null);
            });
          }}
        >
          <FieldGroup>
            <RuleFields fields={fields} rule={rule} onChange={setRule} />
          </FieldGroup>
          <p className="text-xs text-muted-foreground">
            Now: {ruleText(fields, l.rule)}. A narrower rule removes no ticket.
          </p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy !== undefined}>
              {busy === "rule" && <Spinner />}
              Save the rule
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setRule(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {l.undo && <UndoNotice link={l} now={now} />}
      {l.missingStates.length > 0 && (
        <Alert>
          <AlertTitle>The project lacks some of {l.targetKey}'s states</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>
              Tickets in <span className="font-mono">{l.missingStates.join(", ")}</span> show in the
              board's Unknown column until the project has them, or the field mapping maps them.
            </span>
            <Button
              variant="outline"
              size="sm"
              className="text-foreground"
              disabled={busy !== undefined}
              onClick={() => act("states", () => adoptTargetStates(projectId, l.states))}
            >
              {busy === "states" && <Spinner />}
              Use {l.targetKey}'s states for this project
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <section className="flex flex-col gap-2" aria-labelledby="source-mapping">
        <h4 id="source-mapping" className="text-sm font-medium">
          How {l.label}'s records become tickets
        </h4>
        <p className="text-sm text-muted-foreground">
          {l.mappingSet
            ? "This project has its own field mapping."
            : `Today's mapping: the title, the state by name and the description come from ${l.label}; the other fields stay dev-hub's.`}
        </p>
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => openProjectSource(projectId, MAPPING_PART)}
          >
            Field mapping
            <ArrowRightIcon />
          </Button>
        </div>
      </section>
      {conn && conn.writes.length > 0 && (
        <section className="flex flex-col gap-2 border-t pt-4" aria-labelledby="source-agents">
          <div className="flex items-start gap-3">
            <Switch
              id="source-agents"
              checked={l.agentsWrite}
              disabled={busy !== undefined}
              onCheckedChange={(on) =>
                act("agents", () => configure(projectId, { agentsWrite: on }))
              }
            />
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="source-agents">Agents may write to {l.label}</Label>
              <p className="text-xs text-muted-foreground">
                {l.agentsWrite
                  ? `The lead and a ticket's sessions may change ${l.targetKey}'s titles, states, descriptions and comments in ${l.label}, where others see them${as ? ` as ${conn!.account}'s` : ""}. Their comments say they came from dev-hub.`
                  : `Off: agents write their handoff to the project's own fields only. On, they may change ${l.targetKey}'s records in ${l.label}${as}.`}
              </p>
            </div>
          </div>
        </section>
      )}
      <p className="border-t pt-4 text-sm text-muted-foreground">
        {l.tickets} ticket{l.tickets === 1 ? " is" : "s are"} in step with {l.label}
        {l.detached ? `; ${l.detached} detached` : ""}
        {l.unsent
          ? `; ${l.unsent} edit${l.unsent === 1 ? " isn't" : "s aren't"} in ${l.label} yet (shown on each ticket)`
          : ""}
        .
      </p>
      <UnlinkDialog
        link={l}
        name={name}
        open={confirming}
        onOpenChange={setConfirming}
        onError={setError}
      />
    </div>
  );
}

/** The Test's answer: the records read, or why they couldn't be, with what to do. */
function TestResult({ result }: { result: TryResult }) {
  if (result.error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>{result.error.message}</AlertTitle>
        {result.error.action && <AlertDescription>{result.error.action}</AlertDescription>}
      </Alert>
    );
  }
  const keys = (result.preview ?? []).map((p) => p.title.split(" · ")[0]);
  return (
    <p role="status" className="text-sm text-status-success">
      {result.summary} just now{keys.length > 0 ? `: ${keys.join(", ")}` : ""}.
    </p>
  );
}

/** The last mapping change, and its undo. */
function UndoNotice({ link: l, now }: { link: Link; now: number }) {
  const undo = l.undo!;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const [error, setError] = useState<string>();
  const fields = undo.labels.join(", ");
  const what =
    undo.fields.length === 0
      ? `No field became ${l.label}'s.`
      : undo.replaced > 0
        ? `${fields} became ${l.label}'s; ${undo.replaced} ticket${undo.replaced === 1 ? "" : "s"} had a dev-hub value there, which ${l.label}'s replaced.`
        : `${fields} became ${l.label}'s; no dev-hub value was replaced.`;
  return (
    <Alert>
      <HistoryIcon />
      <AlertTitle>The field mapping changed {ago(undo.at, now)}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>{what}</span>
        {done && <span className="text-status-success">{done}</span>}
        {error && <Problem>{error}</Problem>}
        <Button
          variant="outline"
          size="sm"
          className="text-foreground"
          onClick={() => setOpen(true)}
        >
          Undo…
        </Button>
      </AlertDescription>
      <AlertDialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo the last mapping change?</AlertDialogTitle>
            <AlertDialogDescription>
              The mapping before it comes back and {l.targetKey}'s synced tickets are read again.
              {undo.replaced > 0
                ? ` The dev-hub values it replaced in ${fields} are written back.`
                : ""}{" "}
              Tickets that came in since keep {l.label}'s values. You can undo the undo the same
              way.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                setBusy(true);
                setError(undefined);
                undoMapping(l.projectId).then(
                  (out) => {
                    setBusy(false);
                    setOpen(false);
                    setDone(
                      `Undone: ${out.restored} value${out.restored === 1 ? "" : "s"} written back${out.skipped ? `, ${out.skipped} skipped` : ""}.`,
                    );
                  },
                  (err: unknown) => {
                    setBusy(false);
                    setOpen(false);
                    setError(errorText(err));
                  },
                );
              }}
            >
              {busy && <Spinner />}
              Undo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Alert>
  );
}
