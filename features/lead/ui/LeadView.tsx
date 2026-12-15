// The `lead` view: the way into the lead's chat. Once the lead has a session,
// it puts the chat (the sessions view) in its place; before that, it says
// what the lead is and starts it when the user asks.

import {
  errorText,
  openSettings,
  openView,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  type PaneId,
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
  Skeleton,
  Spinner,
} from "@dev-hub/core/ui";
import { SparklesIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { LEAD_SETTINGS, openLead, useLead } from "./data.ts";

export function LeadView({ pane }: { params: Record<string, string>; pane: PaneId }) {
  const { load, reload } = useLead();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();
  const sessionId = load.state === "ready" ? load.data.lead?.sessionId : undefined;

  const start = async () => {
    setStarting(true);
    setError(undefined);
    try {
      await openLead(pane);
    } catch (e) {
      setError(errorText(e));
      setStarting(false);
    }
  };

  // A lead that ran before: show its chat here. Only reads: whoever opened
  // this view (an agent's hub.openView too) starts nothing. It replaces this view in the
  // pane's history, so going back passes the lead instead of landing here again (T-60).
  useEffect(() => {
    if (sessionId)
      openView({ kind: "session", params: { id: sessionId } }, pane, { replace: true });
  }, [sessionId, pane]);

  if (load.state === "loading" || sessionId) {
    return (
      <div className="flex flex-col gap-3 p-6">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-72" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertTitle>Couldn't load the lead</AlertTitle>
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
  const seen = load.data.projectIds.length;
  // No project at all: the checklist would be empty, so adding a folder comes first.
  const none = load.data.candidates.length === 0;
  const next = none ? "add" : seen === 0 ? "choose" : "start";
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SparklesIcon />
        </EmptyMedia>
        <EmptyTitle>The lead</EmptyTitle>
        <EmptyDescription>
          One Claude session you talk to first. It hands work to sessions in the projects you let it
          see and follows them for you. It has no file or shell tools of its own, and permission
          prompts in its sessions still come to you.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <p className="text-sm text-muted-foreground">
          {none
            ? "There are no projects yet. Add a folder, then choose the ones it sees."
            : seen === 0
              ? "It sees no projects yet."
              : `It sees ${seen} project${seen === 1 ? "" : "s"}.`}
        </p>
        {error && (
          <Alert variant="destructive" className="text-left">
            <AlertTitle>Couldn't start the lead</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          {none && (
            <Button onClick={() => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD)}>
              Add a project folder
            </Button>
          )}
          {!none && (
            <Button
              variant={next === "start" ? "default" : "outline"}
              onClick={() => void start()}
              disabled={starting}
            >
              {starting && <Spinner />}
              Start the lead
            </Button>
          )}
          {!none && (
            <Button
              variant={next === "choose" ? "default" : "outline"}
              onClick={() => openSettings(LEAD_SETTINGS, "projects")}
            >
              Choose projects
            </Button>
          )}
        </div>
      </EmptyContent>
    </Empty>
  );
}
