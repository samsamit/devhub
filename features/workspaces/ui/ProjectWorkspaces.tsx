// A project's Workspaces part in its settings (workspaces.md 5): how a ticket
// gets its own place (none, a git worktree, or the person's own command), and
// the list of the project's workspaces with their ticket, status and Remove.
// Only the person sets it: the verb is theirs alone, so this form is where it
// is set. Verbs only (P4).

import { errorText, useUnsavedSettings, type ProjectSettingsPartProps } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Skeleton,
  Spinner,
  ToggleGroup,
  ToggleGroupItem,
} from "@dev-hub/core/ui";
import { FolderGit2Icon } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { CheckedCheckout, CheckedWorkspace, Kind, Setting } from "../contract.ts";
import {
  confirmSetting,
  draftOf,
  openingDraft,
  removeCheckout,
  useCheckouts,
  useProposedEdit,
  saveSetting,
  useSetting,
  useWorkspaces,
  type SettingDraft,
} from "./data.ts";
import { RemoveFolder, RemoveWorkspace, readyText } from "./TicketWorkspace.tsx";

const KIND_LABELS: Record<Kind, string> = {
  none: "None",
  worktree: "Git worktree",
  custom: "Custom command",
};

const KIND_HELP: Record<Kind, string> = {
  none: "Sessions on a ticket run in the project folder.",
  worktree:
    "dev-hub makes one git worktree per ticket inside the project folder, and the ticket's sessions run there.",
  custom:
    "Your own command makes, checks and removes each ticket's workspace. It runs as `<command> <arguments> create|status|remove`, with JSON in and out.",
};

export function ProjectWorkspaces({ project }: ProjectSettingsPartProps) {
  const [setting, retrySetting] = useSetting(project);
  return (
    <div className="flex flex-col gap-6">
      {setting.state === "loading" && (
        <div className="flex flex-col gap-3" aria-label="Loading the workspace setting">
          <Skeleton className="h-8 w-72" />
          <Skeleton className="h-24 w-full" />
        </div>
      )}
      {setting.state === "error" && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't load the workspace setting</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{setting.message}</span>
            <Button variant="outline" size="sm" onClick={retrySetting}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {setting.state === "ready" && <SettingForm project={project} setting={setting.value} />}
      <WorkspaceList project={project} />
      <CheckoutList project={project} />
    </div>
  );
}

function SettingForm({ project, setting }: { project: string; setting: Setting }) {
  const saved = draftOf(setting);
  const [draft, setDraft] = useState<SettingDraft>(() => openingDraft(project, saved));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const key = JSON.stringify(saved);
  const [filled, setFilled] = useState(() => JSON.stringify(draft) !== key);
  // A setting saved elsewhere replaces the form (not on opening: Edit may have filled it).
  const [seen, setSeen] = useState(key);
  if (seen !== key) {
    setSeen(key);
    setDraft(JSON.parse(key) as SettingDraft);
    setFilled(false);
  }
  // Edit of a proposal while this form is already open.
  useProposedEdit(project, (patch) => {
    setDraft({ ...(JSON.parse(key) as SettingDraft), ...patch });
    setFilled(true);
  });
  const dirty = JSON.stringify(draft) !== key;
  useUnsavedSettings(dirty);
  const set = (patch: Partial<SettingDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    saveSetting(project, draft, saved).then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {filled && dirty && (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>Filled in from a setting proposal.</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setDraft(JSON.parse(key) as SettingDraft);
                setFilled(false);
              }}
            >
              Reset
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <FieldGroup>
        <Field>
          <FieldLabel>How a ticket gets its own place</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={draft.kind}
            onValueChange={(v) => v && set({ kind: v as Kind })}
            aria-label="How a ticket gets its own place"
          >
            {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
              <ToggleGroupItem key={k} value={k}>
                {KIND_LABELS[k]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <FieldDescription>{KIND_HELP[draft.kind]}</FieldDescription>
        </Field>
        {draft.kind === "worktree" && (
          <>
            <Field>
              <FieldLabel htmlFor="ws-where">Where</FieldLabel>
              <Input
                id="ws-where"
                value={draft.where}
                onChange={(e) => set({ where: e.target.value })}
              />
              <FieldDescription>
                Inside the project folder. {"{key}"} is the ticket's key, {"{slug}"} its title.
                Claude Code keeps its own worktrees in .claude/worktrees too.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="ws-branch">Branch</FieldLabel>
              <Input
                id="ws-branch"
                value={draft.branch}
                onChange={(e) => set({ branch: e.target.value })}
              />
              <FieldDescription>Lowercased. An existing branch is checked out.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="ws-base">Base branch</FieldLabel>
              <Input
                id="ws-base"
                value={draft.base}
                placeholder="The repo's main branch"
                onChange={(e) => set({ base: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="ws-setup">Setup command</FieldLabel>
              <Input
                id="ws-setup"
                value={draft.setup}
                placeholder="e.g. pnpm install --frozen-lockfile"
                className="font-mono"
                onChange={(e) => set({ setup: e.target.value })}
              />
              <FieldDescription>
                Optional, run once inside each new worktree. Split at spaces into a command and its
                arguments, never run through a shell; only PATH, HOME, LANG and TMPDIR reach it.
              </FieldDescription>
            </Field>
          </>
        )}
        {draft.kind === "custom" && (
          <Field>
            <FieldLabel htmlFor="ws-custom">Command</FieldLabel>
            <Input
              id="ws-custom"
              value={draft.custom}
              placeholder="e.g. /Users/you/bin/workspace --json"
              className="font-mono"
              onChange={(e) => set({ custom: e.target.value })}
            />
            <FieldDescription>
              An executable file and its arguments, split at spaces, never run through a shell.
              dev-hub adds create, status or remove last, sends the ticket as JSON on standard input
              and reads JSON back. It runs in the project folder with only PATH, HOME, LANG and
              TMPDIR, and its workspace must be inside the project folder.
            </FieldDescription>
          </Field>
        )}
      </FieldGroup>
      {setting.stopped && setting.kind !== "none" && (
        <Alert variant="destructive">
          <AlertTitle>Workspaces are stopped</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>
              {setting.stopped}. Check the file first: confirming lets dev-hub run it as it is now.
            </span>
            <ConfirmCommand project={project} setting={setting} />
          </AlertDescription>
        </Alert>
      )}
      {(draft.kind === "worktree" ? draft.setup : draft.kind === "custom" ? draft.custom : "") && (
        <p className="text-xs text-muted-foreground">
          The command's file is pinned when you save: if it changes, workspaces stop until you
          confirm it.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={busy || !dirty}>
          {busy && <Spinner />}
          Save
        </Button>
        {dirty && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(saved)}>
            Discard
          </Button>
        )}
        {error && (
          <span role="alert" className="min-w-0 text-sm text-status-danger">
            {error}
          </span>
        )}
      </div>
    </form>
  );
}

/** Confirms the kept commands at their files' contents now, the person's explicit word. */
function ConfirmCommand({ project, setting }: { project: string; setting: Setting }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const confirm = () => {
    setBusy(true);
    setError(undefined);
    confirmSetting(project, setting.kind).then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={confirm}>
        {busy && <Spinner />}
        Confirm the command
      </Button>
      {error && <span role="alert">{error}</span>}
    </span>
  );
}

/** Each state's label and tone, with the tone's classes written out for the build to find. */
const TONES = {
  success: "bg-status-success-soft text-status-success",
  warning: "bg-status-warning-soft text-status-warning",
  danger: "bg-status-danger-soft text-status-danger",
  info: "bg-status-info-soft text-status-info",
} as const;

const STATUS: Record<CheckedWorkspace["status"], { label: string; tone: keyof typeof TONES }> = {
  ok: { label: "Checked out", tone: "success" },
  missing: { label: "Missing", tone: "warning" },
  broken: { label: "Broken", tone: "danger" },
};

function StatusBadge({ w }: { w: CheckedWorkspace }) {
  const s = w.ready ? { label: "Can go", tone: "info" as const } : STATUS[w.status];
  return (
    <Badge
      variant="outline"
      className={`border-transparent ${TONES[s.tone]}`}
      title={w.message ?? undefined}
    >
      {s.label}
    </Badge>
  );
}

/** "2 uncommitted · merged into main", what the checks found. */
function detailOf(w: CheckedWorkspace): string {
  const parts = [
    w.branch ?? "",
    w.changes ? `${w.changes} uncommitted` : "",
    w.commits === 0 ? "no commits yet" : "",
    w.commits ? `${w.commits} commit${w.commits === 1 ? "" : "s"}` : "",
    w.merged === true ? `merged into ${w.base}` : "",
    w.ticket ? w.ticket.state : "ticket deleted",
  ];
  return parts.filter(Boolean).join(" · ");
}

function WorkspaceList({ project }: { project: string }) {
  const [list, retry] = useWorkspaces(project);
  return (
    <section className="flex flex-col gap-2" aria-label="The project's workspaces">
      <h3 className="text-sm font-medium">Workspaces</h3>
      {list.state === "loading" && <Skeleton className="h-14 w-full" />}
      {list.state === "error" && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't list the workspaces</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{list.message}</span>
            <Button variant="outline" size="sm" onClick={retry}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {list.state === "ready" && list.value.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderGit2Icon />
            </EmptyMedia>
            <EmptyTitle>No workspaces yet</EmptyTitle>
            <EmptyDescription>
              Starting work on a ticket makes its workspace, once the project gives tickets their
              own place.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {list.state === "ready" && list.value.length > 0 && (
        <ItemGroup className="rounded-md border">
          {list.value.map((w) => (
            <Item key={w.id} size="sm" className="rounded-none border-b last:border-b-0">
              <ItemContent className="min-w-0">
                <ItemTitle className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0">{w.ticketKey}</span>
                  <span className="truncate font-normal" title={w.ticket?.title}>
                    {w.ticket?.title ?? ""}
                  </span>
                  <StatusBadge w={w} />
                </ItemTitle>
                <ItemDescription
                  className="truncate"
                  title={`${w.path}\n${w.ready ? readyText(w) : ""}`}
                >
                  {detailOf(w)}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <RemoveWorkspace workspace={w} />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      )}
    </section>
  );
}

/** "1a2b3c4 · read by PR #12 · Fix the total", what its checks found. */
function checkoutDetail(c: CheckedCheckout): string {
  return [
    c.commit.slice(0, 7),
    c.changes ? `${c.changes} uncommitted` : "",
    c.session ? `read by ${c.session.title}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The code put in a folder for reading, such as a pull request's; nothing while there is none. */
function CheckoutList({ project }: { project: string }) {
  const [list, retry] = useCheckouts(project);
  if (list.state === "loading" || (list.state === "ready" && list.value.length === 0)) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="The project's checkouts">
      <h3 className="text-sm font-medium">Checkouts for review</h3>
      {list.state === "error" && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't list the checkouts</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{list.message}</span>
            <Button variant="outline" size="sm" onClick={retry}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {list.state === "ready" && (
        <>
          <p className="text-sm text-muted-foreground">
            The code of pull requests under review, for sessions to read. Remove one when you are
            done with it; its session stays.
          </p>
          <ItemGroup className="rounded-md border">
            {list.value.map((c) => (
              <Item key={c.id} size="sm" className="rounded-none border-b last:border-b-0">
                <ItemContent className="min-w-0">
                  <ItemTitle className="flex min-w-0 items-center gap-2">
                    <span className="truncate" title={c.label}>
                      {c.label}
                    </span>
                    <Badge
                      variant="outline"
                      className={`border-transparent ${TONES[STATUS[c.status].tone]}`}
                    >
                      {STATUS[c.status].label}
                    </Badge>
                  </ItemTitle>
                  <ItemDescription className="truncate" title={c.path}>
                    {checkoutDetail(c)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <RemoveFolder
                    name={`Remove the checkout of ${c.label}`}
                    title={`Remove the checkout of ${c.label}?`}
                    text={`The folder ${c.path} goes; the pull request and its sessions stay. dev-hub refuses if anything in it is uncommitted.`}
                    remove={() => removeCheckout(c.projectId, c.id)}
                  />
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        </>
      )}
    </section>
  );
}
