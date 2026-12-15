// "Chat with recruiter" (T-54): the button each candidate and the Hirings
// page offer, and the `recruiter` view another feature (a room's candidate
// member) or an agent's hub.openView opens. The button is the person's click,
// so it starts the recruiter when it isn't there; the view only reads: when
// the recruiter is gone, it asks the person to start it.

import { errorText, openView, type PaneId } from "@dev-hub/core/client";
import {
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
import { MessagesSquareIcon, UserPlusIcon } from "lucide-react";
import { useEffect, useState, type ComponentProps } from "react";
import type { Candidate } from "../contract.ts";
import { chatWithRecruiter, focusRecruiterChat } from "./chat.ts";
import { startRecruiter, useRecruiter } from "./data.ts";

export const RECRUITER_VIEW = "recruiter";

/** Opens the recruiter's chat about one candidate, or all of them (`candidate` null). */
export function ChatButton({
  candidate,
  pane,
  label = "Chat with recruiter",
  ...button
}: {
  candidate: Pick<Candidate, "id" | "projectId"> | null;
  /** The pane the button is in: the chat opens in the other one. */
  pane?: PaneId;
  label?: string;
} & Omit<ComponentProps<typeof Button>, "onClick">) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const open = () => {
    setBusy(true);
    setError(undefined);
    chatWithRecruiter(candidate, pane).then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false);
        setError(errorText(e));
      },
    );
  };
  return (
    <>
      <Button {...button} disabled={busy || button.disabled} onClick={open}>
        {busy ? <Spinner /> : <MessagesSquareIcon aria-hidden />}
        {label}
      </Button>
      {error && <span className="text-xs text-status-danger">{error}</span>}
    </>
  );
}

/** The `recruiter` view: pins what the chat is about, then puts the recruiter's chat in its place. */
export function RecruiterView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const recruiter = useRecruiter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const about =
    params.candidate && params.project ? { id: params.candidate, projectId: params.project } : null;
  const sessionId = recruiter?.sessionId;
  const aboutId = about?.id;
  const aboutProject = about?.projectId;
  useEffect(() => {
    if (!sessionId) return;
    focusRecruiterChat(
      sessionId,
      aboutId && aboutProject ? { id: aboutId, projectId: aboutProject } : null,
    );
    // In this view's place, as the lead's view does: going back skips the hand-over, and
    // a view an agent opened stays theirs (T-68).
    openView({ kind: "session", params: { id: sessionId } }, pane, { replace: true });
  }, [sessionId, aboutId, aboutProject, pane]);

  if (recruiter === undefined || sessionId) {
    return <Skeleton className="m-4 h-24" />;
  }
  const start = () => {
    setBusy(true);
    setError(undefined);
    startRecruiter().then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false);
        setError(errorText(e));
      },
    );
  };
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <UserPlusIcon />
        </EmptyMedia>
        <EmptyTitle>The recruiter isn't running</EmptyTitle>
        <EmptyDescription>
          It drafts agents for your team and talks them through with you. It has no file or shell
          tools, and it never hires: you do.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {error && <p className="text-sm text-status-danger">{error}</p>}
        <Button onClick={start} disabled={busy}>
          {busy && <Spinner />}
          Start the recruiter
        </Button>
      </EmptyContent>
    </Empty>
  );
}
