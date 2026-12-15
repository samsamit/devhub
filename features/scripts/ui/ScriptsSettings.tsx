// Settings → Scripts (docs/specs/scripts.md 4): the scripts folder's files with the settings that
// use each and their pin state, the commands that live outside it with Move here, and New script.

import { errorText } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  NativeSelect,
  NativeSelectOption,
  RowMenus,
  Skeleton,
  Spinner,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  FileCodeIcon,
  FolderOpenIcon,
  PlusIcon,
  ShieldCheckIcon,
  SquareArrowOutUpRightIcon,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { KIND_INFO, KINDS, NAME, type ScriptKind } from "../kinds.ts";
import {
  createScript,
  loadScripts,
  moveHere,
  openFile,
  repin,
  reveal,
  useScripts,
  type FolderFile,
  type ScriptsList,
  type Use,
} from "./data.ts";

const isMac = () => typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
const FINDER = () => (isMac() ? "Show in Finder" : "Show in the file browser");

/** A use with the project it belongs to, for the rows. */
type Placed = Use & { project: string | null };

const placed = (list: ScriptsList): Placed[] => [
  ...list.projects.flatMap((p) => p.uses.map((u) => ({ ...u, project: p.name }))),
  ...list.shared.map((u) => ({ ...u, project: null })),
];

const STATE = {
  pinned: { label: "Pinned", tone: "bg-status-success-soft text-status-success" },
  changed: { label: "Changed", tone: "bg-status-danger-soft text-status-danger" },
  checked: { label: "Not pinned", tone: "bg-status-neutral-soft text-status-neutral" },
} as const;
const STATE_HINT = {
  pinned: "Its files are as you pinned them.",
  changed: "A file changed since you pinned it.",
  checked: "An editor outside dev-hub's home isn't pinned, so its updates keep working.",
} as const;

function StateBadge({ state }: { state: Use["state"] }) {
  return (
    <Badge className={`shrink-0 ${STATE[state].tone}`} title={STATE_HINT[state]}>
      {STATE[state].label}
    </Badge>
  );
}

const where = (u: Placed) => (u.project ? `${u.label} · ${u.project}` : u.label);

/** What a changed use means, said directly (it decides whether to re-pin), and why. */
function Changed({ use }: { use: Placed }) {
  if (use.state !== "changed") return null;
  return (
    <span className="text-xs break-words text-status-danger">
      Stopped until you re-pin it{use.reason ? `: ${use.reason}` : "."}
    </span>
  );
}

/** A confirmed action on a use: re-pin it, or move its script here. */
type Ask = { what: "repin" | "move"; use: Placed };
type Notice = { ok: boolean; text: string };

export function ScriptsSettings() {
  const load = useScripts();
  const [asking, setAsking] = useState<Ask | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading scripts">
        <Skeleton className="h-8 w-60" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't read the scripts folder</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={() => void loadScripts()}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  const uses = placed(load);
  const outside = uses.filter((u) => !u.inFolder);
  const ask = (what: Ask["what"], use: Placed) => {
    setNotice(null);
    setAsking({ what, use });
  };
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted-foreground">
        The commands dev-hub runs for you live in{" "}
        <code className="break-all text-foreground">{load.folder}</code> by default. Agents may
        write drafts there; only you make one executable, set it and pin it.
      </p>
      {notice && (
        <p
          role={notice.ok ? "status" : "alert"}
          className={`text-sm ${notice.ok ? "text-status-success" : "text-status-danger"}`}
        >
          {notice.text}
        </p>
      )}
      <FolderSection files={load.files} uses={uses} onAsk={ask} />
      <OutsideSection uses={outside} onAsk={ask} />
      <AskDialog ask={asking} onClose={() => setAsking(null)} onDone={setNotice} />
    </div>
  );
}

type OnAsk = (what: Ask["what"], use: Placed) => void;

// ---- The folder ---------------------------------------------------------------------

function FolderSection(props: { files: FolderFile[]; uses: Placed[]; onAsk: OnAsk }) {
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const showFolder = () => {
    setFailure(null);
    reveal().catch((e: unknown) => setFailure(errorText(e)));
  };
  return (
    <section className="flex flex-col gap-3" aria-labelledby="scripts-folder">
      <div className="flex flex-wrap items-center gap-2">
        <h4 id="scripts-folder" className="flex-1 text-sm font-medium">
          In the folder
        </h4>
        <Button variant="outline" size="sm" onClick={showFolder}>
          <FolderOpenIcon />
          {FINDER()}
        </Button>
        <Button size="sm" onClick={() => setCreating(true)}>
          <PlusIcon />
          New script
        </Button>
      </div>
      {failure && (
        <p role="alert" className="text-xs text-status-danger">
          {failure}
        </p>
      )}
      {props.files.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No scripts yet</EmptyTitle>
            <EmptyDescription>
              Start one with New script (a workspace adapter, a trigger script or an editor
              wrapper), or move a command you already use here from the list below.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {props.files.map((f) => (
            <FileRow
              key={f.path}
              file={f}
              uses={props.uses.filter((u) => u.script === f.path)}
              onAsk={props.onAsk}
            />
          ))}
        </ul>
      )}
      <NewScriptDialog open={creating} onOpenChange={setCreating} />
    </section>
  );
}

function FileRow({ file, uses, onAsk }: { file: FolderFile; uses: Placed[]; onAsk: OnAsk }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(null);
    work()
      .catch((e: unknown) => setFailure(errorText(e)))
      .finally(() => setBusy(false));
  };
  const actions = (): RowAction[] => [
    {
      type: "item",
      label: "Open in editor",
      icon: SquareArrowOutUpRightIcon,
      onSelect: () => act(() => openFile(file.name)),
    },
    {
      type: "item",
      label: FINDER(),
      icon: FolderOpenIcon,
      onSelect: () => act(() => reveal(file.name)),
    },
    ...uses
      .filter((u) => u.state === "changed")
      .map((u): RowAction => ({
        type: "item",
        label: `Re-pin for ${where(u)}…`,
        icon: ShieldCheckIcon,
        afterClose: true,
        onSelect: () => onAsk("repin", u),
      })),
  ];
  return (
    <li>
      <RowMenus label={file.name} actions={actions} className="gap-3 py-2 pr-2 pl-3">
        <FileCodeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-sm" title={file.path}>
              {file.name}
            </span>
            {!file.executable && (
              <Badge variant="outline" className="shrink-0">
                Not executable
              </Badge>
            )}
            {uses.length === 0 && (
              <Badge variant="outline" className="shrink-0">
                Not used
              </Badge>
            )}
          </span>
          {uses.map((u) => (
            <span key={u.id} className="flex min-w-0 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-2 text-xs">
                <span className="truncate text-muted-foreground" title={where(u)}>
                  {where(u)}
                </span>
                <StateBadge state={u.state} />
                {u.state === "changed" && (
                  <Button variant="outline" size="xs" onClick={() => onAsk("repin", u)}>
                    Re-pin…
                  </Button>
                )}
              </span>
              <Changed use={u} />
            </span>
          ))}
        </span>
        {busy && <Spinner className="shrink-0" />}
      </RowMenus>
      {failure && (
        <p role="alert" className="px-3 pb-2 text-xs text-status-danger">
          {failure}
        </p>
      )}
    </li>
  );
}

// ---- Outside the folder -------------------------------------------------------------

function OutsideSection({ uses, onAsk }: { uses: Placed[]; onAsk: OnAsk }) {
  if (uses.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="scripts-outside">
      <div className="flex flex-col gap-1">
        <h4 id="scripts-outside" className="text-sm font-medium">
          Outside the folder
        </h4>
        <p className="text-xs text-muted-foreground">
          Commands your settings run from elsewhere. Move here copies a script into the folder,
          points the setting at the copy and pins it.
        </p>
      </div>
      <ul className="flex flex-col divide-y rounded-lg border">
        {uses.map((u) => (
          <li key={u.id} className="flex items-center gap-3 py-2 pr-2 pl-3">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate text-sm" title={where(u)}>
                  {where(u)}
                </span>
                <StateBadge state={u.state} />
              </span>
              <span
                className="truncate font-mono text-xs text-muted-foreground"
                title={u.script ?? u.command}
              >
                {u.script ?? u.command}
              </span>
              <Changed use={u} />
              {!u.movable && (
                <span className="text-xs text-muted-foreground">
                  {u.script === null
                    ? "A program, not a script: it stays where it is."
                    : "Outside your home folder or inside an app: it stays where it is."}
                </span>
              )}
            </span>
            <span className="flex shrink-0 flex-wrap justify-end gap-2">
              {u.state === "changed" && (
                <Button variant="outline" size="xs" onClick={() => onAsk("repin", u)}>
                  Re-pin…
                </Button>
              )}
              {u.movable && (
                <Button variant="outline" size="xs" onClick={() => onAsk("move", u)}>
                  Move here…
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---- Re-pin and Move here, confirmed ------------------------------------------------

const PAUSES = "If the trigger is on, it pauses until you switch it on again.";

function AskDialog(props: {
  ask: Ask | null;
  onClose: () => void;
  onDone: (notice: Notice) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { ask } = props;
  const close = () => {
    if (busy) return;
    setError(null);
    props.onClose();
  };
  const run = () => {
    if (!ask) return;
    const { use } = ask;
    const paused = use.kind === "trigger" ? ` ${PAUSES}` : "";
    setBusy(true);
    setError(null);
    const work =
      ask.what === "repin"
        ? repin(use.id).then(() => `Re-pinned ${where(use)}.${paused}`)
        : moveHere(use.id).then((out) => `Moved: ${where(use)} now runs ${out.path}.${paused}`);
    work
      .then((text) => {
        setBusy(false);
        props.onDone({ ok: true, text });
        props.onClose();
      })
      .catch((e: unknown) => {
        setBusy(false);
        setError(errorText(e));
      });
  };
  const file = ask?.use.script ?? ask?.use.command ?? "";
  return (
    <Dialog open={ask !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent showCloseButton={!busy}>
        {ask && (
          <>
            <DialogHeader>
              <DialogTitle>
                {ask.what === "repin"
                  ? "Run it as it is now?"
                  : "Move this script into the folder?"}
              </DialogTitle>
              <DialogDescription>
                {ask.what === "repin"
                  ? `Re-pinning accepts ${file} as it reads now for ${where(ask.use)}. Read it first.`
                  : `dev-hub copies it into the scripts folder, points ${where(ask.use)} at the copy and pins the copy as it is now.`}
              </DialogDescription>
            </DialogHeader>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
              {ask.what === "repin" ? (
                ask.use.reason && <li className="break-words">{ask.use.reason}</li>
              ) : (
                <>
                  <li className="break-all">
                    From <code>{file}</code>; the old file stays.
                  </li>
                  <li>Files it reads beside itself are not copied.</li>
                </>
              )}
              {ask.use.kind === "trigger" && <li>{PAUSES}</li>}
            </ul>
            {error && (
              <p role="alert" className="text-sm text-status-danger">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button onClick={run} disabled={busy}>
                {busy && <Spinner />}
                {ask.what === "repin" ? "Re-pin" : "Move here"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---- New script ---------------------------------------------------------------------

function NewScriptDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [kind, setKind] = useState<ScriptKind>("workspace");
  const [name, setName] = useState(KIND_INFO.workspace.name);
  const [error, setError] = useState<string | null>(null);
  const [written, setWritten] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const invalid = !NAME.test(name.trim());
  const change = (open: boolean) => {
    if (!open) {
      setError(null);
      setWritten(null);
      setKind("workspace");
      setName(KIND_INFO.workspace.name);
    }
    props.onOpenChange(open);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (invalid || busy) return;
    setBusy(true);
    setError(null);
    createScript(kind, name.trim())
      .then((out) => setWritten(out.path))
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog open={props.open} onOpenChange={change}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New script</DialogTitle>
          <DialogDescription>
            A starting file in the scripts folder, to edit. It isn't executable and nothing uses it
            until you make it executable and set it.
          </DialogDescription>
        </DialogHeader>
        {written ? (
          <>
            <p role="status" className="text-sm">
              Written: <code className="break-all">{written}</code>. Edit it, run{" "}
              <code>chmod +x</code> on it, then set it in {KIND_INFO[kind].setIn}.
            </p>
            {error && (
              <p role="alert" className="text-sm text-status-danger">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => void openFile(name.trim()).catch((e) => setError(errorText(e)))}
              >
                Open in editor
              </Button>
              <DialogClose asChild>
                <Button>Done</Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} noValidate>
            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor="script-kind">Kind</FieldLabel>
                <NativeSelect
                  id="script-kind"
                  value={kind}
                  onChange={(e) => {
                    const next = e.target.value as ScriptKind;
                    // A name still the old kind's own follows the kind.
                    if (name === KIND_INFO[kind].name) setName(KIND_INFO[next].name);
                    setKind(next);
                  }}
                >
                  {KINDS.map((k) => (
                    <NativeSelectOption key={k} value={k}>
                      {KIND_INFO[k].label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <FieldDescription>Set it in {KIND_INFO[kind].setIn}.</FieldDescription>
              </Field>
              <Field data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="script-name">File name</FieldLabel>
                <Input
                  id="script-name"
                  value={name}
                  aria-invalid={invalid || undefined}
                  onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                  }}
                  className="font-mono"
                />
                {invalid && (
                  <FieldError>Letters, digits, dots, dashes and underscores only.</FieldError>
                )}
              </Field>
              {error && (
                <p role="alert" className="text-sm text-status-danger">
                  {error}
                </p>
              )}
            </FieldGroup>
            <DialogFooter className="mt-4">
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={invalid || busy}>
                {busy && <Spinner />}
                Write it
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
