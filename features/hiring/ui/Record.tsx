// A candidate's record on the Hirings page (docs/specs/hiring-discuss.md 5):
// the brief it answers, its revisions with the note each came with (widened
// fields marked), and its notes: messages between the recruiter and the
// requester, and read-only, the comments and replies of T-49's thread. The
// conversation itself is the recruiter's chat (Chat with recruiter).

import { errorText } from "@dev-hub/core/client";
import { Alert, AlertDescription, AlertTitle, Badge, Button, Skeleton, cn } from "@dev-hub/core/ui";
import { useEffect, useState } from "react";
import type { Candidate, ThreadEntry } from "../contract.ts";
import { WidenedList } from "./CandidateCard.tsx";
import { getRevisions, loadThread, useRequest, useThread, type Revision } from "./data.ts";

const time = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const AUTHOR: Record<ThreadEntry["author"], string> = {
  person: "You",
  recruiter: "Recruiter",
  requester: "Requester",
};

/** The brief a candidate answers: who asked, and for what. */
export function RequestLine({ requestId }: { requestId: string | null }) {
  const request = useRequest(requestId);
  if (!request) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Asked for by{" "}
      {request.requesterSession
        ? `the session “${request.requesterTitle ?? ""}”`
        : (request.requesterTitle ?? "you")}
      : <span className="text-foreground">{request.need}</span>
      {request.constraints ? ` · Limits: ${request.constraints}` : ""}
    </p>
  );
}

/** Its revisions, newest first, each with its note and the widening fields it changed. */
export function Revisions({ candidate }: { candidate: Candidate }) {
  const [revisions, setRevisions] = useState<Revision[]>();
  const [error, setError] = useState<string>();
  const { projectId, id, revision } = candidate;
  const load = () =>
    getRevisions({ projectId, id }).then(
      (r) => {
        setRevisions(r);
        setError(undefined);
      },
      (e: unknown) => setError(errorText(e)),
    );
  useEffect(() => {
    void load();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- a new revision loads them again
  }, [projectId, id, revision]);
  if (revision === 1 && !error) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="Revisions">
      <h3 className="text-sm font-medium">Revisions</h3>
      {error ? (
        <Alert className="w-auto">
          <AlertTitle>The revisions didn't load</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{error}</span>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : !revisions ? (
        <Skeleton className="h-12" />
      ) : (
        <ol className="flex flex-col gap-2">
          {revisions.toReversed().map((r) => (
            <li key={r.revision} className="flex flex-col gap-1 text-sm">
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Revision {r.revision}</span> ·{" "}
                <span title={r.createdAt}>{time(r.createdAt)}</span>
              </p>
              <p className={cn(!r.note && "text-muted-foreground")}>
                {r.note ?? (r.revision === 1 ? "Proposed." : "No note.")}
              </p>
              {r.widened.length > 0 && <WidenedList widened={r.widened} />}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Its notes: the recruiter and the requester's messages, and the earlier thread, read-only. */
export function Notes({ candidate }: { candidate: Candidate }) {
  const entries = useThread(candidate.id);
  const [error, setError] = useState<string>();
  const { projectId, id } = candidate;
  const load = () =>
    loadThread({ projectId, id }).then(
      () => setError(undefined),
      (e: unknown) => setError(errorText(e)),
    );
  useEffect(() => {
    void load();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- loads once per candidate
  }, [projectId, id]);
  if (entries.length === 0 && !error) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="Notes">
      <h3 className="text-sm font-medium">Notes</h3>
      {error && (
        <p className="text-sm text-status-danger">
          {error}{" "}
          <Button size="xs" variant="link" onClick={() => void load()}>
            Retry
          </Button>
        </p>
      )}
      <ol className="flex flex-col gap-2">
        {entries.map((e) => (
          <Entry key={e.id} entry={e} />
        ))}
      </ol>
    </section>
  );
}

function Entry({ entry }: { entry: ThreadEntry }) {
  return (
    <li
      className={cn(
        "flex flex-col gap-1 rounded-md border border-border p-2 text-sm",
        entry.author === "person" && "bg-muted",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{AUTHOR[entry.author]}</span>
        <span>revision {entry.revision}</span>
        {entry.part && (
          <Badge
            variant="outline"
            className="max-w-full font-mono"
            title={entry.quote ?? undefined}
          >
            <span className="truncate">{entry.part}</span>
          </Badge>
        )}
        <span title={entry.createdAt}>{time(entry.createdAt)}</span>
      </div>
      <p className="whitespace-pre-wrap">{entry.text}</p>
    </li>
  );
}
