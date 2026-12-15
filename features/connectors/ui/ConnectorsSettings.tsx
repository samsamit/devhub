// Settings, Data connectors (docs/specs/connectors.md 13.1): one row per
// connection (its kind's mark, its name, the account, its state in plain
// words, how many projects use it, and a row menu: Test, Edit, Confirm
// command, Replace the key, Remove…), adding one (a kind, then the form drawn
// from its setup fields), editing and replacing a key, and choosing a project
// to link, which is linked in its own settings. It acts through the
// connectors verbs only (P4); each row subscribes to its own item (D13).

import {
  errorText,
  openSettings,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  useIds,
  type SettingsPageProps,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertDialog,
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
  FieldDescription,
  FieldLabel,
  Input,
  RowMenus,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  ArrowLeftIcon,
  CheckIcon,
  FlaskConicalIcon,
  KeyRoundIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  ShieldCheckIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import type { Connection } from "../contract.ts";
import {
  editConnection,
  kindsStore,
  linksStore,
  projectsStore,
  removeConnection,
  retryConnectors,
  setSecret,
  targetsOf,
  useConnection,
  useConnectorsLoad,
  useKind,
  useProjectName,
  connectionsStore,
} from "./data.ts";
import { Problem, SetupForm, type Saved } from "./forms.tsx";
import { CONNECTORS_SETTINGS, ITEMS, KindMark, openProjectSource } from "./parts.tsx";

const toList = () => openSettings(CONNECTORS_SETTINGS);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function ConnectorsSettings({ item }: SettingsPageProps) {
  const load = useConnectorsLoad();
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading data connectors">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the data connectors</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={retryConnectors}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  const [what = "", arg = ""] = (item ?? "").split(/:(.*)/s);
  const content =
    item === ITEMS.add ? (
      <ChooseKind />
    ) : what === "new" ? (
      <AddConnection kind={arg} />
    ) : what === "edit" ? (
      <EditConnection id={arg} />
    ) : what === "key" ? (
      <ReplaceKey id={arg} />
    ) : item === ITEMS.link ? (
      <ChooseProject />
    ) : null;
  if (!content) return <Overview />;
  return (
    <div className="@container flex flex-col gap-6">
      <div>
        <Button variant="ghost" size="sm" className="-ml-2" onClick={toList}>
          <ArrowLeftIcon />
          Data connectors
        </Button>
      </div>
      {content}
    </div>
  );
}

// ---- The list -------------------------------------------------------------------

function Overview() {
  const ids = useIds(connectionsStore);
  const addButton = (
    <Button size="sm" onClick={() => openSettings(CONNECTORS_SETTINGS, ITEMS.add)}>
      <PlusIcon />
      Add a connection
    </Button>
  );
  if (ids.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <PlugIcon />
          </EmptyMedia>
          <EmptyTitle>No ticket source connected yet</EmptyTitle>
          <EmptyDescription>
            Add a connection (a Linear workspace with its key, or your own command), then link a
            project to it: its records show as the project's tickets, kept in step.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>{addButton}</EmptyContent>
      </Empty>
    );
  }
  return (
    <section className="flex flex-col gap-3" aria-labelledby="connectors-list">
      <div className="flex flex-wrap items-center gap-2">
        <h4 id="connectors-list" className="flex-1 text-sm font-medium">
          Connections
        </h4>
        <Button
          variant="outline"
          size="sm"
          onClick={() => openSettings(CONNECTORS_SETTINGS, ITEMS.link)}
        >
          Link a project
        </Button>
        {addButton}
      </div>
      <ul className="flex flex-col divide-y rounded-lg border">
        {ids.map((id) => (
          <ConnectionRow key={id} id={id} />
        ))}
      </ul>
    </section>
  );
}

type Tested = { ok: boolean; text: string };

function ConnectionRow({ id }: { id: string }) {
  const c = useConnection(id);
  const kind = useKind(c?.kind ?? "");
  const [busy, setBusy] = useState<string>();
  const [tested, setTested] = useState<Tested>();
  const [removing, setRemoving] = useState(false);
  if (!c) return null;
  const hasSecret = kind?.setup.some((f) => f.type === "secret") ?? c.hasSecret;
  const act = (what: string, action: () => Promise<Tested | void>) => {
    setBusy(what);
    setTested(undefined);
    action()
      .then((out) => out && setTested(out))
      .catch((e: unknown) => setTested({ ok: false, text: errorText(e) }))
      .finally(() => setBusy(undefined));
  };
  const test = () =>
    act("test", async () => {
      const targets = await targetsOf(id);
      return {
        ok: true,
        text: `It answered just now: ${plural(targets.length, "target")}${
          targets.length ? ` (${targets.map((t) => t.key).join(", ")})` : ""
        }.`,
      };
    });
  const confirm = () => act("confirm", () => editConnection(id, {}).then(() => undefined));
  const replaceKey = () => openSettings(CONNECTORS_SETTINGS, ITEMS.key(id));
  const actions = (): RowAction[] => [
    { type: "item", label: "Test", icon: FlaskConicalIcon, onSelect: test },
    {
      type: "item",
      label: "Edit",
      icon: PencilIcon,
      onSelect: () => openSettings(CONNECTORS_SETTINGS, ITEMS.edit(id)),
    },
    ...(c.state === "changed"
      ? [
          {
            type: "item",
            label: "Confirm command",
            icon: ShieldCheckIcon,
            onSelect: confirm,
          } as const,
        ]
      : []),
    ...(hasSecret
      ? [
          {
            type: "item",
            label: "Replace the key",
            icon: KeyRoundIcon,
            onSelect: replaceKey,
          } as const,
        ]
      : []),
    { type: "separator" },
    {
      type: "item",
      label: "Remove…",
      icon: Trash2Icon,
      destructive: true,
      afterClose: true,
      onSelect: () => setRemoving(true),
    },
  ];
  const name = `${c.label} · ${c.kindLabel}`;
  const fix =
    c.state === "changed"
      ? { label: "Confirm command", run: confirm }
      : c.state !== "ok" && hasSecret
        ? { label: "Replace the key", run: replaceKey }
        : undefined;
  return (
    <li>
      <RowMenus label={name} actions={actions} className="gap-3 py-2 pr-2 pl-3">
        <KindMark kind={c.kind} className="size-4 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium" title={name}>
            {name}
          </span>
          <span className="truncate text-xs text-muted-foreground" title={c.account}>
            {c.account} · {c.links === 0 ? "no project uses it" : plural(c.links, "project")}
          </span>
          {c.state !== "ok" && (
            <span className="flex min-w-0 items-center gap-1 text-xs text-status-warning">
              <TriangleAlertIcon className="size-3 shrink-0" aria-hidden />
              <span className="truncate" title={c.stateText ?? undefined}>
                {c.stateText ?? c.state}
              </span>
            </span>
          )}
        </span>
        {busy && <Spinner className="shrink-0" />}
        {fix && (
          <Button variant="outline" size="xs" disabled={busy !== undefined} onClick={fix.run}>
            {fix.label}
          </Button>
        )}
      </RowMenus>
      {tested && (
        <p
          role={tested.ok ? "status" : "alert"}
          className={`px-3 pb-2 text-xs ${tested.ok ? "text-status-success" : "text-status-danger"}`}
        >
          {tested.text}
        </p>
      )}
      <RemoveDialog
        connection={c}
        open={removing}
        onOpenChange={setRemoving}
        onError={(text) => setTested({ ok: false, text })}
      />
    </li>
  );
}

/** One string from the links and projects stores, so a list re-renders only when it changes. */
function useLinked(select: (projects: typeof projectsStore, links: typeof linksStore) => string) {
  return useSyncExternalStore(
    (l) => {
      const a = projectsStore.subscribe(l);
      const b = linksStore.subscribe(l);
      return () => {
        a();
        b();
      };
    },
    () => select(projectsStore, linksStore),
  );
}

/** Remove…: refused while a project follows it, so then it names those projects instead. */
function RemoveDialog(props: {
  connection: Connection;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onError: (message: string) => void;
}) {
  const c = props.connection;
  const users = useLinked((_, links) =>
    [...links.getState().items.values()]
      .filter((l) => l.connectionId === c.id)
      .map((l) => l.projectId)
      .join("\n"),
  );
  const using = users ? users.split("\n") : [];
  const [busy, setBusy] = useState(false);
  const name = `${c.label} · ${c.kindLabel}`;
  return (
    <AlertDialog open={props.open} onOpenChange={(o) => !busy && props.onOpenChange(o)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {using.length > 0 ? `${name} is in use` : `Remove ${name}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {using.length > 0
              ? "Unlink the projects that follow it first, in each project's Ticket source:"
              : `dev-hub forgets the connection${c.hasSecret ? " and deletes its key from your system's secret store; the key stays valid in the source until you revoke it there" : ""}. Nothing changes in the source.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {using.length > 0 && (
          <ul className="flex flex-col gap-1">
            {using.map((p) => (
              <ProjectLink key={p} id={p} />
            ))}
          </ul>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{using.length > 0 ? "Close" : "Keep it"}</AlertDialogCancel>
          {using.length === 0 && (
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                removeConnection(c.id)
                  .catch((e: unknown) => props.onError(errorText(e)))
                  .finally(() => {
                    setBusy(false);
                    props.onOpenChange(false);
                  });
              }}
            >
              {busy && <Spinner />}
              Remove
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ProjectLink({ id }: { id: string }) {
  const name = useProjectName(id);
  return (
    <li>
      <Button variant="link" size="sm" className="h-auto p-0" onClick={() => openProjectSource(id)}>
        {name ?? id}
      </Button>
    </li>
  );
}

// ---- Adding, editing, a key ------------------------------------------------------------

/** The kind picker: each kind with what its form asks for. */
function ChooseKind() {
  const kinds = useIds(kindsStore);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="connectors-kind">
      <h4 id="connectors-kind" className="text-sm font-medium">
        What kind of source?
      </h4>
      <ul className="flex flex-col gap-2">
        {kinds.map((k) => (
          <KindChoice key={k} kind={k} />
        ))}
      </ul>
    </section>
  );
}

function KindChoice({ kind }: { kind: string }) {
  const k = useKind(kind);
  if (!k) return null;
  return (
    <li>
      <Button
        variant="outline"
        className="h-auto w-full justify-start gap-3 px-3 py-2 text-start font-normal"
        aria-label={k.label}
        aria-describedby={`kind-${kind}-asks`}
        onClick={() => openSettings(CONNECTORS_SETTINGS, ITEMS.addKind(kind))}
      >
        <KindMark kind={kind} className="size-4 shrink-0" />
        <span className="flex min-w-0 flex-col">
          <span className="font-medium">{k.label}</span>
          <span id={`kind-${kind}-asks`} className="truncate text-xs text-muted-foreground">
            Asks for {k.setup.map((f) => f.label).join(", ") || "nothing"}
          </span>
        </span>
      </Button>
    </li>
  );
}

function AddConnection({ kind }: { kind: string }) {
  const k = useKind(kind);
  const [saved, setSaved] = useState<Saved>();
  if (!k) return <Problem>dev-hub has no kind of source called “{kind}”.</Problem>;
  if (saved) return <SavedNotice saved={saved} />;
  return (
    <section className="flex flex-col gap-4" aria-labelledby="connectors-add">
      <h4 id="connectors-add" className="flex items-center gap-2 text-sm font-medium">
        <KindMark kind={kind} className="size-4" />
        Add a {k.label} connection
      </h4>
      <SetupForm kind={k} onSaved={setSaved} onCancel={toList} />
    </section>
  );
}

/** What the source answered when the connection was saved: its name, account, writes and targets. */
function SavedNotice({ saved }: { saved: Saved }) {
  const c = saved.connection;
  const targets = saved.targets ?? [];
  return (
    <div className="flex flex-col gap-4">
      <Alert>
        <CheckIcon />
        <AlertTitle>
          Saved {c.label} · {c.kindLabel}
        </AlertTitle>
        <AlertDescription className="flex flex-col gap-1">
          <span>As {c.account}.</span>
          <span>
            {c.canWrite === false || c.writes.length === 0
              ? "It reads only: edits of its tickets stay in dev-hub."
              : `dev-hub may write back: ${c.writes.join(", ")}.`}
          </span>
          <span>
            {targets.length === 0
              ? "It lists nothing to follow yet."
              : `${plural(targets.length, "target")} to follow: ${targets.map((t) => `${t.key} · ${t.name}`).join(", ")}.`}
          </span>
        </AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => openSettings(CONNECTORS_SETTINGS, ITEMS.link)}>
          Link a project
        </Button>
        <Button size="sm" variant="ghost" onClick={toList}>
          Done
        </Button>
      </div>
    </div>
  );
}

function EditConnection({ id }: { id: string }) {
  const c = useConnection(id);
  const k = useKind(c?.kind ?? "");
  if (!c || !k) return <Problem>That connection is gone.</Problem>;
  return (
    <section className="flex flex-col gap-4" aria-labelledby="connectors-edit">
      <h4 id="connectors-edit" className="flex items-center gap-2 text-sm font-medium">
        <KindMark kind={c.kind} className="size-4" />
        Edit {c.label} · {c.kindLabel}
      </h4>
      {c.state === "changed" && (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>{c.stateText ?? "The command changed since you set it"}</AlertTitle>
          <AlertDescription>
            It doesn't run until you confirm it. Saving checks it and confirms the file as it is
            now.
          </AlertDescription>
        </Alert>
      )}
      <SetupForm kind={k} connection={c} onSaved={toList} onCancel={toList} />
    </section>
  );
}

/** Replace the key: a password field, never filled back in. */
function ReplaceKey({ id }: { id: string }) {
  const c = useConnection(id);
  const k = useKind(c?.kind ?? "");
  const [secret, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!c) return <Problem>That connection is gone.</Problem>;
  const field = k?.setup.find((f) => f.type === "secret");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    setSecret(id, secret.trim()).then(toList, (err: unknown) => {
      setError(errorText(err));
      setBusy(false);
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <h4 className="text-sm font-medium">
        Replace the key of {c.label} · {c.kindLabel}
      </h4>
      <Field>
        <FieldLabel htmlFor="connectors-secret">{field?.label ?? "Key"}</FieldLabel>
        <Input
          id="connectors-secret"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={secret}
          onChange={(e) => setText(e.target.value)}
        />
        <FieldDescription>
          {field?.help ? `${field.help} ` : ""}dev-hub checks it with the source first; links
          stopped by a refused key sync again at once.
        </FieldDescription>
      </Field>
      {error && <Problem>{error}</Problem>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || secret.trim() === ""}>
          {busy && <Spinner />}
          Test and save
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={toList}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// ---- Linking: which project -----------------------------------------------------------

/** "Link a project": the project is chosen here, and linked in its own settings. */
function ChooseProject() {
  const free = useLinked((projects, links) => {
    const { ids, items } = projects.getState();
    const linked = links.getState().items;
    return ids.filter((id) => !items.get(id)?.hidden && !linked.has(id)).join("\n");
  });
  const ids = free ? free.split("\n") : [];
  const [projectId, setProjectId] = useState("");
  if (ids.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No project to link</EmptyTitle>
          <EmptyDescription>
            Every project already has a ticket source, or there are none. Add a project folder
            first.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button
            variant="outline"
            onClick={() => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD)}
          >
            Add a project folder
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (projectId) openProjectSource(projectId);
      }}
    >
      <h4 className="text-sm font-medium">Link a project to a ticket source</h4>
      <Field>
        <FieldLabel htmlFor="connectors-project">Project</FieldLabel>
        <Select value={projectId} onValueChange={setProjectId}>
          <SelectTrigger id="connectors-project" className="w-full">
            <SelectValue placeholder="Choose a project" />
          </SelectTrigger>
          <SelectContent>
            {ids.map((id) => (
              <ProjectOption key={id} id={id} />
            ))}
          </SelectContent>
        </Select>
      </Field>
      <div>
        <Button type="submit" size="sm" disabled={!projectId}>
          Continue in its settings
        </Button>
      </div>
    </form>
  );
}

function ProjectOption({ id }: { id: string }) {
  const name = useProjectName(id);
  return <SelectItem value={id}>{name ?? id}</SelectItem>;
}
