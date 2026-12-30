// On a ticket's page (ticket-page.md 4, 5): in its Work tab (`tickets.ticket`)
// the workspace's folder, branch and uncommitted changes, and once the ticket
// is done, its branch merged and nothing uncommitted, the offer to remove it
// (workspaces.md 5); in its header (`tickets.header`) the branch as a chip.
// Removing is the person's call, confirmed first. Nothing without a workspace.

import { errorText, openSettings } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Spinner,
} from "@dev-hub/core/ui";
import { FolderGit2Icon, GitBranchIcon, SquarePenIcon } from "lucide-react";
import { useState } from "react";
import type { CheckedWorkspace } from "../contract.ts";
import { AppLine } from "./AppChip.tsx";
import { removeWorkspace, useTicketWorkspace } from "./data.ts";
import {
  FILES_SETTINGS,
  openLabel,
  openWorkspace,
  useEditorName,
  useOpenFailure,
  useOpening,
  whyNot,
} from "./open.ts";

export function TicketWorkspace({ id }: { id: string; passive: boolean }) {
  const state = useTicketWorkspace(id);
  if (state.state !== "ready" || !state.value) return null;
  return <WorkspaceSection workspace={state.value} />;
}

/**
 * In the header: the branch (the folder on hover) and the button that opens the workspace in
 * the editor, or why it can't; a failure to open shows on a row of its own below. Nothing
 * without a workspace.
 */
export function WorkspaceBranch({ id }: { id: string; passive: boolean }) {
  const state = useTicketWorkspace(id);
  const w = state.state === "ready" ? state.value : null;
  if (!w) return null;
  return (
    <>
      <span className="flex min-w-0 items-center gap-1">
        <span
          className="flex max-w-48 min-w-0 items-center gap-1 text-xs text-muted-foreground"
          title={`Workspace: ${w.path}${w.branch ? `\nBranch: ${w.branch}` : ""}`}
        >
          <GitBranchIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate font-mono">{w.branch ?? "workspace"}</span>
        </span>
        <OpenWorkspace workspace={w} />
      </span>
      <OpenFailure ticketId={w.ticketId} />
    </>
  );
}

function OpenWorkspace({ workspace: w }: { workspace: CheckedWorkspace }) {
  const name = useEditorName();
  const busy = useOpening(w.ticketId);
  const why = whyNot(w);
  const label = openLabel(name);
  return (
    <>
      {/* Said, not a disabled button: a reason on hover reaches no keyboard or touch. */}
      {why && <span className="shrink-0 text-xs text-status-warning">Can't open: {why}</span>}
      {/* With no editor set it opens the setting, whatever the folder's state. */}
      {(!why || name === null) && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          title={label}
          disabled={busy}
          onClick={() => void openWorkspace("editor", w.projectId, w.ticketId)}
        >
          {busy ? <Spinner /> : <SquarePenIcon />}
        </Button>
      )}
    </>
  );
}

const FAILED = { editor: "The editor didn't open", reveal: "The file browser didn't open" };

/** The last failure to open this ticket's workspace, after everything else in the header. */
function OpenFailure({ ticketId }: { ticketId: string }) {
  const failure = useOpenFailure(ticketId);
  if (!failure) return null;
  return (
    <Alert variant="destructive" className="order-last basis-full">
      <AlertTitle>{FAILED[failure.action]}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>{failure.message}</span>
        {failure.action === "editor" && (
          <Button variant="outline" size="sm" onClick={() => openSettings(FILES_SETTINGS)}>
            Editor settings
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** What its check found, in words: "2 uncommitted changes · 3 commits". */
function stateText(w: CheckedWorkspace): string {
  if (w.status === "missing") return "Its folder is gone.";
  if (w.status === "broken") return w.message ?? "Not a usable checkout.";
  const parts = [
    w.changes === null
      ? null
      : w.changes === 0
        ? "Nothing uncommitted"
        : `${w.changes} uncommitted change${w.changes === 1 ? "" : "s"}`,
    w.commits === null ? null : `${w.commits} commit${w.commits === 1 ? "" : "s"}`,
    w.merged ? `merged into ${w.base ?? "the base"}` : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

function WorkspaceSection({ workspace: w }: { workspace: CheckedWorkspace }) {
  return (
    <section aria-label="Workspace" className="flex flex-col gap-2">
      <h3 className="min-h-7 text-sm leading-7 font-medium">Workspace</h3>
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 truncate font-mono text-xs" title={w.path}>
          {w.path}
        </span>
      </div>
      {w.branch && (
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 truncate font-mono text-xs" title={w.branch}>
            {w.branch}
          </span>
          {w.base && <span className="shrink-0 text-xs text-muted-foreground">from {w.base}</span>}
        </div>
      )}
      <p
        className={
          w.status === "ok" ? "text-xs text-muted-foreground" : "text-xs text-status-warning"
        }
      >
        {stateText(w)}
      </p>
      {w.kind === "custom" && <AppLine ticketId={w.ticketId} />}
      {w.ready && <ReadyLine workspace={w} />}
    </section>
  );
}

/** Why it is ready, in words: "done and merged into main". */
export const readyText = (w: CheckedWorkspace) =>
  w.merged
    ? `The ticket is done and ${w.branch} is merged into ${w.base}.`
    : w.pull === "merged"
      ? "The ticket is done and its pull request is merged."
      : w.commits === 0
        ? `The ticket is done and ${w.branch} has no commits of its own.`
        : "The ticket is done.";

export function RemoveWorkspace({
  workspace,
  size = "sm",
}: {
  workspace: CheckedWorkspace;
  size?: "sm" | "xs";
}) {
  return (
    <RemoveFolder
      size={size}
      title={`Remove ${workspace.ticketKey}'s workspace?`}
      text={
        workspace.kind === "worktree"
          ? `The folder ${workspace.path} goes; its branch ${workspace.branch ?? ""} stays. dev-hub refuses if anything in it is uncommitted.`
          : `Your workspace command removes ${workspace.path}. dev-hub refuses if anything in it is uncommitted.`
      }
      remove={() => removeWorkspace(workspace.projectId, workspace.id)}
    />
  );
}

/** Remove, confirmed first, for a workspace or a checkout; a refusal shows beside it. */
export function RemoveFolder({
  size = "sm",
  name,
  title,
  text,
  remove: run,
}: {
  size?: "sm" | "xs";
  /** The button's accessible name, when "Remove" alone doesn't say what. */
  name?: string;
  title: string;
  text: string;
  remove: () => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const remove = () => {
    setBusy(true);
    setError(undefined);
    run().then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <span className="flex min-w-0 items-center gap-2">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" size={size} disabled={busy} aria-label={name}>
            Remove
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            <AlertDialogDescription>{text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={remove}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error && (
        <span role="alert" className="truncate text-status-danger" title={error}>
          {error}
        </span>
      )}
    </span>
  );
}

function ReadyLine({ workspace }: { workspace: CheckedWorkspace }) {
  return (
    <div className="flex min-w-0 items-start gap-2 text-xs">
      <span className="min-w-0 flex-1 break-words text-muted-foreground" title={workspace.path}>
        {readyText(workspace)} Its workspace can go.
      </span>
      <span className="flex max-w-1/2 min-w-0 shrink-0 justify-end">
        <RemoveWorkspace workspace={workspace} size="xs" />
      </span>
    </div>
  );
}
