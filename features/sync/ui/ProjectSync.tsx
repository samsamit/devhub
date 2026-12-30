// A project's Branch sync part in its settings (docs/specs/branch-sync.md 7): how the last sync
// went, the problem when there is one, and the setting, which only the person saves.

import {
  callVerb,
  closeSettings,
  errorText,
  openView,
  useItem,
  useUnsavedSettings,
  type ProjectSettingsPartProps,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner,
  Switch,
} from "@dev-hub/core/ui";
import { CircleAlertIcon, FolderSyncIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { DEFAULT_SETTING, type ConnectionLine, type SyncProject } from "../contract.ts";
import { ago, countsOf, retry, syncStore, useSyncLoad } from "./data.ts";
import { ProblemActions, ProblemBody } from "./Problem.tsx";
import { changes, useProposedEdit, type Draft } from "./proposed.ts";

type Options = {
  repo: boolean;
  remotes: { name: string; url: string }[];
  branches: string[];
  remote: string | null;
  branch: string | null;
  connection: ConnectionLine[];
  pin: string | null;
};

/** What the repo offers, read for one remote: its connection is the one a save pins. */
type Read = { remote: string | null; value: Options };

export function ProjectSync({ project }: ProjectSettingsPartProps) {
  const load = useSyncLoad();
  const sync = useItem(syncStore, project);
  const [read, setRead] = useState<Read>();
  /** What dev-hub picks by itself, as first read: choosing another remote doesn't change it. */
  const [picks, setPicks] = useState<Pick<Options, "remote" | "branch">>();
  const [problem, setProblem] = useState<string>();
  const [chosen, setChosen] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const remote = chosen ?? sync?.setting.remote ?? null;
  const connectionChanged = sync?.status.blocker?.kind === "connection";
  const loaded = load.state === "ready";
  useEffect(() => {
    if (!loaded) return;
    let live = true;
    setProblem(undefined);
    callVerb<Options>("sync.options", {
      projectId: project,
      ...(remote ? { remote } : {}),
    }).then(
      (value) => {
        if (!live) return;
        setRead({ remote: remote ?? value.remote, value });
        setPicks((p) => p ?? { remote: value.remote, branch: value.branch });
      },
      (error: unknown) => live && setProblem(errorText(error)),
    );
    return () => {
      live = false;
    };
  }, [project, remote, loaded, connectionChanged, tries]);
  if (load.state === "error" && !sync) {
    return <Failed title="Couldn't load branch sync" message={load.message} onRetry={retry} />;
  }
  if (problem && !read) {
    return (
      <div className="flex flex-col gap-6">
        {sync?.setting.on ? <SyncState project={sync} /> : null}
        <Failed
          title="Couldn't read the project's branches"
          message={problem}
          onRetry={() => setTries((n) => n + 1)}
        >
          {sync?.setting.on ? <SwitchOff project={project} /> : null}
        </Failed>
      </div>
    );
  }
  if (!read || !picks) {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading branch sync">
        <Skeleton className="h-5 w-72" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  const again = () => setTries((n) => n + 1);
  if (!read.value.repo || read.value.remotes.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        {sync?.setting.on ? <SyncState project={sync} /> : null}
        <NothingToSync repo={read.value.repo} onCheck={again}>
          {sync?.setting.on ? <SwitchOff project={project} /> : null}
        </NothingToSync>
      </div>
    );
  }
  const accept =
    sync?.setting.on && connectionChanged && read.remote === sync.setting.remote ? sync : null;
  return (
    <div className="flex flex-col gap-6">
      {sync?.setting.on ? <SyncState project={sync} /> : null}
      {accept ? (
        <Changed
          project={project}
          pinned={accept.setting.connection}
          options={read.value}
          onReadAgain={again}
        />
      ) : null}
      <SettingForm
        project={project}
        sync={sync}
        picks={picks}
        read={read}
        readProblem={problem}
        onRemote={setChosen}
        onReadAgain={again}
      />
    </div>
  );
}

function NothingToSync(props: { repo: boolean; onCheck: () => void; children?: ReactNode }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FolderSyncIcon />
        </EmptyMedia>
        <EmptyTitle>{props.repo ? "No remote to sync with" : "No git repo"}</EmptyTitle>
        <EmptyDescription>
          {props.repo
            ? "dev-hub keeps a branch up to date with its remote. Add one with git remote add."
            : "dev-hub can keep a project's main branch up to date when its folder is in a git repo."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row flex-wrap justify-center">
        <Button variant="outline" size="sm" onClick={props.onCheck}>
          Check again
        </Button>
        {props.children}
      </EmptyContent>
    </Empty>
  );
}

function Failed(props: {
  title: string;
  message: string;
  onRetry: () => void;
  children?: ReactNode;
}) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{props.title}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span className="break-words">{props.message}</span>
        <span className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={props.onRetry}>
            Retry
          </Button>
          {props.children}
        </span>
      </AlertDescription>
    </Alert>
  );
}

/** The folder can't be read, so there is no form: sync can still be switched off. */
function SwitchOff({ project }: { project: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const off = () => {
    setBusy(true);
    callVerb("sync.setSetting", { projectId: project, on: false })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Button variant="outline" size="sm" disabled={busy} onClick={off}>
        Switch off
      </Button>
      {error ? <span role="alert">{error}</span> : null}
    </>
  );
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function SyncState({ project }: { project: SyncProject }) {
  const { status, problem } = project;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  // What it says is new: so is the time it is told at.
  useEffect(() => setNow(Date.now()), [status]);
  const syncNow = () => {
    setBusy(true);
    setError(undefined);
    callVerb("sync.now", { projectId: project.id })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  const working = busy || status.running;
  const when = [
    status.checkedAt ? `Checked ${ago(status.checkedAt, now)}` : "Not checked yet",
    ...(status.nextAt ? [`next at ${timeOf(status.nextAt)}`] : []),
    ...(status.lastMove ? [`branch last moved ${ago(status.lastMove.at, now)}`] : []),
  ];
  return (
    <section
      aria-label="State"
      data-sync-state
      tabIndex={-1}
      className="flex flex-col gap-3 rounded-md border border-border p-4 text-sm outline-none"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
          <p
            role="status"
            className={
              problem && !working
                ? "flex items-center gap-1.5 font-medium text-status-warning"
                : "font-medium break-words"
            }
          >
            {problem && !working ? (
              <CircleAlertIcon className="size-4 shrink-0" aria-hidden />
            ) : null}
            {working ? "Syncing" : problem ? "Can't sync" : status.note}
          </p>
          {problem && countsOf(project) ? <p>{countsOf(project)}.</p> : null}
          <p className="text-xs text-muted-foreground">{when.join(", ")}</p>
        </div>
        {/* With a problem its Try again does this. */}
        {problem && problem.state !== "looking" ? null : (
          <Button variant="outline" size="sm" disabled={working} onClick={syncNow}>
            {working ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <RefreshCwIcon data-icon="inline-start" />
            )}
            Sync now
          </Button>
        )}
      </div>
      {problem ? (
        <>
          <ProblemBody project={project} problem={problem} inSettings />
          {problem.state === "looking" ? <p>A session is looking into it.</p> : null}
          {problem.state === "skipped" ? (
            <p className="text-muted-foreground">
              You skipped this. dev-hub keeps trying, and asks again when something else is in the
              way.
            </p>
          ) : null}
          <ProblemActions
            problem={problem}
            inSettings
            onOpenSession={(id) => {
              closeSettings();
              openView({ kind: "session", params: { id } }, "center");
            }}
          />
        </>
      ) : null}
      {error ? (
        <p role="alert" className="break-words text-status-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}

const EVERY: readonly (readonly [minutes: number, label: string])[] = [
  [5, "Every 5 minutes"],
  [15, "Every 15 minutes"],
  [30, "Every 30 minutes"],
  [60, "Every hour"],
  [180, "Every 3 hours"],
  [720, "Every 12 hours"],
  [1440, "Once a day"],
];

function SettingForm(props: {
  project: string;
  sync: SyncProject | undefined;
  picks: Pick<Options, "remote" | "branch">;
  read: Read;
  readProblem: string | undefined;
  onRemote: (remote: string | null) => void;
  onReadAgain: () => void;
}) {
  const { project, sync, picks, read, readProblem, onRemote, onReadAgain } = props;
  const { remotes, branches, connection, pin } = read.value;
  const setting = sync?.setting ?? DEFAULT_SETTING;
  const saved: Draft = {
    on: setting.on,
    remote: setting.remote ?? picks.remote,
    branch: setting.branch ?? picks.branch,
    everyMinutes: setting.everyMinutes,
    rebase: setting.rebase,
    onProblem: setting.onProblem,
  };
  const key = JSON.stringify(saved);
  const [draft, setDraft] = useState(saved);
  const [filled, setFilled] = useState(false);
  // A setting saved elsewhere replaces the form.
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setDraft(saved);
    setFilled(false);
  }
  // The remote chosen here went with it.
  useEffect(() => onRemote(null), [key, onRemote]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = JSON.stringify(draft) !== key;
  useUnsavedSettings(dirty);
  const set = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    if (patch.remote !== undefined) onRemote(patch.remote);
  };
  const discard = () => {
    setDraft(saved);
    setFilled(false);
    setError(undefined);
    onRemote(null);
  };
  useProposedEdit(project, (patch) => {
    set({ ...saved, ...patch });
    setFilled(true);
  });
  // Another remote was chosen and its connection isn't on screen yet.
  const stale = read.remote !== draft.remote;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    callVerb("sync.setSetting", {
      projectId: project,
      // Only what differs: switched off alone, the folder needn't even be there.
      ...changes(setting, draft),
      // Only the connection on screen is pinned.
      ...(draft.on && pin ? { expectPin: pin } : {}),
    })
      .then(() => onRemote(null))
      .catch((err: unknown) => {
        setError(errorText(err));
        onReadAgain();
      })
      .finally(() => setBusy(false));
  };
  const every = EVERY.some(([n]) => n === draft.everyMinutes)
    ? EVERY
    : [[draft.everyMinutes, `Every ${draft.everyMinutes} minutes`] as const, ...EVERY];
  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      {filled && dirty ? (
        <Alert>
          <AlertDescription>Filled in from a setting proposal.</AlertDescription>
        </Alert>
      ) : null}
      {/* What is changed while it is saved would be lost with the answer. */}
      <fieldset disabled={busy} className="contents">
        <FieldGroup>
          <Toggle
            id="sync-on"
            label="Keep the branch up to date"
            checked={draft.on}
            onChange={(on) => set({ on })}
          >
            dev-hub fetches and moves your local branch when nothing can get lost. It never pushes,
            and it leaves uncommitted changes and other branches alone.
          </Toggle>
          <Choice
            id="sync-branch"
            label="Branch"
            value={draft.branch}
            choices={withOwn(branches, draft.branch)}
            onChange={(branch) => set({ branch })}
          />
          <Choice
            id="sync-remote"
            label="Remote"
            value={draft.remote}
            choices={withOwn(
              remotes.map((r) => r.name),
              draft.remote,
            )}
            onChange={(name) => set({ remote: name })}
          >
            {remotes.length === 0
              ? "The repo has no remote to sync with."
              : remotes.find((r) => r.name === draft.remote)?.url}
          </Choice>
          {stale ? null : <OwnSettings lines={connection} />}
          <Choice
            id="sync-every"
            label="How often"
            value={String(draft.everyMinutes)}
            choices={every.map(([n, label]) => [String(n), label])}
            onChange={(n) => set({ everyMinutes: Number(n) })}
          />
          <Toggle
            id="sync-rebase"
            label="Rebase local commits when that is clean"
            checked={draft.rebase}
            onChange={(rebase) => set({ rebase })}
          >
            When you and the remote both have new commits, yours go on top of the remote's and get
            new hashes. Conflicts, merges and signed commits are left to you.
          </Toggle>
          <Choice
            id="sync-problem"
            label="When it can't sync"
            value={draft.onProblem}
            choices={[
              ["ask", "Ask me in Needs you"],
              ["agent", "Let a session look into it first"],
            ]}
            onChange={(v) => set({ onProblem: v as Draft["onProblem"] })}
          >
            {draft.onProblem === "agent"
              ? "The session asks before it changes anything and never pushes. If it can't sync after that, you are asked. At most 3 sessions a day."
              : null}
          </Choice>
        </FieldGroup>
      </fieldset>
      {(error ?? readProblem) ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="alert" className="min-w-0 break-words text-status-danger">
            {error ?? readProblem}
          </p>
          {readProblem ? (
            <Button type="button" variant="outline" size="xs" onClick={onReadAgain}>
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy || stale || !dirty}>
          {busy || (stale && !readProblem) ? <Spinner data-icon="inline-start" /> : null}
          Save
        </Button>
        {dirty ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={discard}>
            Discard
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** Names to choose from, with the one set though the repo has it no more. */
const withOwn = (names: readonly string[], own: string | null): [string, string][] =>
  [...(own && !names.includes(own) ? [own] : []), ...names].map((n) => [
    n,
    names.includes(n) ? n : `${n} (gone)`,
  ]);

function Toggle(props: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
}) {
  const about = `${props.id}-about`;
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={props.id}>{props.label}</FieldLabel>
        <FieldDescription id={about}>{props.children}</FieldDescription>
      </FieldContent>
      <Switch
        id={props.id}
        aria-describedby={about}
        checked={props.checked}
        onCheckedChange={props.onChange}
      />
    </Field>
  );
}

function Choice(props: {
  id: string;
  label: string;
  value: string | null;
  choices: readonly (readonly [value: string, label: string])[];
  onChange: (value: string) => void;
  children?: ReactNode;
}) {
  const about = `${props.id}-about`;
  return (
    <Field>
      <FieldLabel htmlFor={props.id}>{props.label}</FieldLabel>
      <Select
        value={props.value ?? ""}
        onValueChange={(v) => v && props.onChange(v)}
        disabled={props.choices.length === 0}
      >
        <SelectTrigger
          id={props.id}
          aria-describedby={props.children ? about : undefined}
          className="w-full @md:w-72"
        >
          <SelectValue placeholder="None" />
        </SelectTrigger>
        <SelectContent>
          {props.choices.map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {props.children ? (
        <FieldDescription id={about} className="break-words">
          {props.children}
        </FieldDescription>
      ) : null}
    </Field>
  );
}

const textOf = (l: ConnectionLine) => `${l.key} = ${l.value}`;

const USED = "Git uses these from the repo's own config when it syncs, with your sign-in.";

function Lines({ lines }: { lines: readonly { text: string; mark?: string }[] }) {
  return (
    <ul aria-label="Git config" className="flex min-w-0 flex-col gap-1 font-mono text-xs">
      {lines.map(({ text, mark }, i) => (
        <li key={i} className="break-all">
          {mark ? <span className="font-sans font-medium">{mark} </span> : null}
          {text}
        </li>
      ))}
    </ul>
  );
}

/** What a save pins, when that is more than the URL beside it. */
function OwnSettings({ lines }: { lines: readonly ConnectionLine[] }) {
  if (lines.every((l) => /^remote\..+\.url$/.test(l.key))) return null;
  return (
    <Alert>
      <AlertTitle className="line-clamp-none">This repo has git settings of its own</AlertTitle>
      <AlertDescription className="flex min-w-0 flex-col gap-2">
        <span>
          {USED} Saving accepts them as they are. When they change, syncing stops until you accept
          them again.
        </span>
        <Lines lines={lines.map((l) => ({ text: textOf(l) }))} />
      </AlertDescription>
    </Alert>
  );
}

/** How the repo connects isn't what the person saved: what differs, and accepting it. */
function Changed(props: {
  project: string;
  pinned: readonly ConnectionLine[];
  options: Options;
  onReadAgain: () => void;
}) {
  const { project, pinned, options, onReadAgain } = props;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const now = options.connection.map(textOf);
  const was = pinned.map(textOf);
  const lines = [
    ...was.filter((text) => !now.includes(text)).map((text) => ({ text, mark: "Was:" })),
    ...now.filter((text) => !was.includes(text)).map((text) => ({ text, mark: "Now:" })),
  ];
  const accept = () => {
    setBusy(true);
    setError(undefined);
    callVerb("sync.setSetting", { projectId: project, expectPin: options.pin })
      .catch((e: unknown) => {
        setError(errorText(e));
        onReadAgain();
      })
      .finally(() => setBusy(false));
  };
  return (
    <Alert>
      <AlertTitle className="line-clamp-none">How the repo connects has changed</AlertTitle>
      <AlertDescription className="flex min-w-0 flex-col gap-2">
        <span>{USED} Accept the change only if you know where it comes from.</span>
        {lines.length > 0 ? (
          <Lines lines={lines} />
        ) : (
          <span>
            What changed is a part that isn't shown: a password, a header or a long value.
          </span>
        )}
        {error ? (
          <span role="alert" className="break-words text-status-danger">
            {error}
          </span>
        ) : null}
        <Button size="sm" className="self-start" disabled={busy} onClick={accept}>
          {busy ? <Spinner data-icon="inline-start" /> : null}
          Accept the change
        </Button>
      </AlertDescription>
    </Alert>
  );
}
