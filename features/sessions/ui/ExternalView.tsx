// The `sessions.external` view: a Claude Code session started outside dev-hub,
// read-only, with "Continue here", which continues a copy (a fork) of it as a
// dev-hub session and shows that session in this pane instead.

import { openView, type PaneId } from "@dev-hub/core/client";
import { Alert, AlertDescription, AlertTitle, Badge, Button, Skeleton } from "@dev-hub/core/ui";
import { CopyIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ChatTranscript } from "./chat/index.ts";
import { errorText } from "./data.ts";
import { GoneView } from "./GoneView.tsx";
import {
  adoptExternal,
  fullTime,
  goneFrom,
  loadExternalTranscript,
  relativeTime,
  type ExternalTranscript,
} from "./external-data.ts";

type State =
  | { state: "loading"; data?: ExternalTranscript }
  | { state: "ready"; data: ExternalTranscript }
  | { state: "error"; message: string; data?: ExternalTranscript };

export function ExternalView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const projectId = params.projectId ?? "";
  const claudeSessionId = params.claudeSessionId ?? "";
  const [load, setLoad] = useState<State>({ state: "loading" });

  const reload = useCallback(() => {
    let current = true;
    setLoad((prev) => ({ state: "loading", data: prev.data }));
    loadExternalTranscript(projectId, claudeSessionId)
      .then((data) => current && setLoad({ state: "ready", data }))
      .catch(
        (e: unknown) =>
          current &&
          setLoad((prev) => ({ state: "error", message: errorText(e), data: prev.data })),
      );
    return () => {
      current = false;
    };
  }, [projectId, claudeSessionId]);
  useEffect(reload, [reload]);

  const data = load.data;
  const gone = !data && load.state === "error" ? goneFrom(load.message) : undefined;
  if (gone === "transcript") {
    return (
      <GoneView
        pane={pane}
        title="This session's transcript is gone"
        description="Claude Code's transcript of this session was deleted from the project's folder, so there is nothing left to show or continue."
      />
    );
  }
  if (gone === "project") {
    return (
      <GoneView
        pane={pane}
        title="This project is no longer in dev-hub"
        description="It was removed, so its sessions started outside dev-hub aren't shown."
      />
    );
  }
  if (!data && load.state === "error") {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertTitle>Couldn't read this session</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{load.message}</span>
            <Button variant="outline" size="sm" onClick={reload}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex flex-col gap-3 p-4" aria-busy="true" aria-label="Loading session">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const { session, items } = data;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
        <Badge variant="outline">Started outside dev-hub · read-only</Badge>
        <span title={fullTime(session.updatedAt)}>Active {relativeTime(session.updatedAt)}</span>
        {session.gitBranch ? (
          <span className="flex min-w-0 items-center gap-1" title={session.gitBranch}>
            <GitBranchIcon className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{session.gitBranch}</span>
          </span>
        ) : null}
        <span className="ms-auto flex items-center gap-1">
          <ResumeCommand id={session.claudeSessionId} />
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Read it again"
            title="Read it again"
            disabled={load.state === "loading"}
            onClick={reload}
          >
            <RefreshCwIcon />
          </Button>
        </span>
      </div>
      {load.state === "error" ? (
        <p role="alert" className="border-b px-4 py-1 text-xs text-destructive">
          Couldn't read it again: {load.message}
        </p>
      ) : null}
      <ChatTranscript
        items={items}
        className="min-h-0 flex-1"
        empty={
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            No messages in this session yet.
          </p>
        }
      />
      <div className="mx-auto w-full max-w-content px-4 pt-2 pb-4">
        <ContinueHere projectId={projectId} claudeSessionId={claudeSessionId} pane={pane} />
      </div>
    </div>
  );
}

function ResumeCommand({ id }: { id: string }) {
  const command = `claude --resume ${id}`;
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="xs"
      className="text-muted-foreground"
      title={`Copy “${command}” to open it in a terminal`}
      onClick={() =>
        void navigator.clipboard
          ?.writeText(command)
          .then(() => setCopied(true))
          .catch(() => setCopied(false))
      }
    >
      <CopyIcon data-icon="inline-start" />
      {copied ? "Copied" : "Resume command"}
    </Button>
  );
}

function ContinueHere({
  projectId,
  claudeSessionId,
  pane,
}: {
  projectId: string;
  claudeSessionId: string;
  pane: PaneId;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const adopt = () => {
    setBusy(true);
    setError(undefined);
    adoptExternal(projectId, claudeSessionId)
      .then((session) => openView({ kind: "session", params: { id: session.id } }, pane))
      .catch((e: unknown) => {
        setError(errorText(e));
        setBusy(false);
      });
  };
  return (
    <Alert>
      <AlertTitle>Continue in dev-hub</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>
          Continues in a copy with this history; the original stays as it was in the terminal.
        </span>
        {error ? (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        ) : null}
        <Button size="sm" onClick={adopt} disabled={busy}>
          {busy ? "Copying…" : "Continue here"}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
