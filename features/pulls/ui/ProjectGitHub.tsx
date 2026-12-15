// A project's GitHub part in its settings (pr-state.md 5.3): the repo and remote, gh's
// account (and "from GITHUB_TOKEN" when a token in the environment wins), the state with what
// to do about it, when GitHub was last read, the budget left, and Check now.

import {
  closeSettings,
  errorText,
  openView,
  type ProjectSettingsPartProps,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
  Spinner,
} from "@dev-hub/core/ui";
import { GitPullRequestIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { ago } from "../match.ts";
import type { RepoStatus } from "../poller.ts";
import { checkNow, retryPulls, usePullsLoad, useStatus } from "./data.ts";
import { projectPrsView } from "./pages.tsx";

/** States that are no fault of GitHub's answer: the folder has no repo to read. */
const NO_REPO = new Set<RepoStatus["state"]>(["noRemote", "notGithub", "several"]);

const TITLES: Partial<Record<RepoStatus["state"], string>> = {
  missing: "GitHub CLI isn't installed",
  signedOut: "gh isn't signed in",
  noAccess: "No access to the repo",
  sso: "SSO authorisation needed",
  rateLimited: "GitHub's limit is used up",
  network: "GitHub couldn't be read",
};

export function ProjectGitHub({ project }: ProjectSettingsPartProps) {
  const load = usePullsLoad();
  const status = useStatus(project);
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading GitHub">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  if (load.state === "error" || !status) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the project's GitHub status</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.state === "error" ? load.message : "No status for this project yet."}</span>
          <Button variant="outline" size="sm" onClick={retryPulls}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (NO_REPO.has(status.state)) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <GitPullRequestIcon />
          </EmptyMedia>
          <EmptyTitle>No GitHub repo</EmptyTitle>
          <EmptyDescription>{status.message}</EmptyDescription>
        </EmptyHeader>
        <CheckNow project={project} label="Read the remotes again" />
      </Empty>
    );
  }
  return <RepoView status={status} />;
}

function RepoView({ status }: { status: RepoStatus }) {
  const now = Date.now();
  const rows: [string, string, string?][] = [
    [
      "Repository",
      status.repo ?? "",
      status.remote ? `from the remote ${status.remote}` : undefined,
    ],
    [
      "Account",
      status.account ?? "Not known yet",
      status.accountSource
        ? `from ${status.accountSource}`
        : status.account
          ? "gh's own login"
          : undefined,
    ],
    [
      "Last checked",
      status.checkedAt ? ago(status.checkedAt, now) : "Not yet",
      status.nextCheckAt
        ? `next at ${new Date(status.nextCheckAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : status.watched
          ? undefined
          : "not polled: no open tickets or sessions active today",
    ],
    [
      "GitHub budget",
      status.budget ? `${status.budget.remaining.toLocaleString()} points left` : "Not known yet",
      status.budget
        ? `this hour, shared with your other tools; refills at ${new Date(status.budget.resetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : undefined,
    ],
  ];
  const title = TITLES[status.state];
  return (
    <div className="flex flex-col gap-4">
      {title && status.message && (
        <Alert variant={status.state === "network" ? "default" : "destructive"}>
          <AlertTitle>{title}</AlertTitle>
          <AlertDescription>{status.message}</AlertDescription>
        </Alert>
      )}
      <dl className="flex flex-col gap-2 text-sm">
        {rows.map(([label, value, note]) => (
          <div key={label} className="flex min-w-0 flex-wrap gap-x-4">
            <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
            <dd className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className="truncate" title={value}>
                {value}
              </span>
              {note && <span className="text-xs text-muted-foreground">{note}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {!status.indexed && status.state === "ok" && (
        <p className="text-xs text-muted-foreground">
          Reading the repo's pull requests for the first time; marks appear as they come in.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Read only, through your own gh: dev-hub never writes to GitHub.
      </p>
      <div className="flex flex-wrap items-start gap-2">
        <CheckNow project={status.projectId} label="Check now" />
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            closeSettings();
            openView(projectPrsView(status.projectId), "center");
          }}
        >
          <GitPullRequestIcon data-icon="inline-start" />
          Pull requests without a ticket
        </Button>
      </div>
    </div>
  );
}

function CheckNow({ project, label }: { project: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await checkNow(project);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-start gap-1">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void run()}>
        {busy ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
        {label}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      )}
    </div>
  );
}
