// A ticket's comment thread on its page (spec 3.1): the last 50 comments,
// "Earlier" for the page before, and a box to add one. The open page loads
// the thread into its own store item; `tickets.commented` appends to it.
// Append-only: no edit, no delete, no mentions.

import { errorText, useItem } from "@dev-hub/core/client";
import { Button, Markdown, Spinner, Textarea } from "@dev-hub/core/ui";
import { useEffect, useState, type FormEvent } from "react";
import { authorText } from "../block.ts";
import { COMMENT_MAX, type Author, type Ticket } from "../contract.ts";
import type { FieldDef } from "../structure.ts";
import { FieldFrame } from "./section.tsx";
import { holdThread, loadThread, postComment, threadsStore } from "./data.ts";

/** Who wrote a comment: "You" for the person, else the block's words ("Session …", "The lead"). */
const authorLabel = (author: Author, source?: string) => {
  if (author.kind === "person") return "You";
  // Someone in the ticket's source: their name, and where they wrote it.
  if (author.kind === "external") return source ? `${author.name} · ${source}` : author.name;
  if (author.kind === "trigger") return `Trigger: ${author.name}`;
  const text = authorText(author);
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export function ThreadSection(props: { ticket: Ticket; field: FieldDef; title: React.ReactNode }) {
  const { ticket, field } = props;
  const thread = useItem(threadsStore, ticket.id);
  const [loadError, setLoadError] = useState<string>();
  const [earlier, setEarlier] = useState(false);
  const { projectId, id: ticketId } = ticket;
  // Held while the page shows it; a reconnect reloads it (data.ts).
  useEffect(() => {
    const { release, loaded } = holdThread({ projectId, id: ticketId });
    loaded.then(
      () => setLoadError(undefined),
      (e: unknown) => setLoadError(errorText(e)),
    );
    return release;
  }, [projectId, ticketId]);
  const older = () => {
    setEarlier(true);
    loadThread(ticket, true).then(
      () => setEarlier(false),
      (e: unknown) => {
        setEarlier(false);
        setLoadError(errorText(e));
      },
    );
  };
  const id = `ticket-${ticket.id}-${field.name}`;
  return (
    <FieldFrame
      id={`${id}-label`}
      type={field.type}
      title={
        <>
          {props.title}
          <span className="ms-2 text-xs font-normal text-muted-foreground tabular-nums">
            {ticket.commentCount}
          </span>
        </>
      }
    >
      {thread?.more && (
        <Button variant="ghost" size="xs" className="self-start" disabled={earlier} onClick={older}>
          {earlier && <Spinner />}
          Earlier comments
        </Button>
      )}
      {!thread && !loadError && <Spinner className="text-muted-foreground" />}
      {loadError && (
        <p role="alert" className="text-sm text-status-danger">
          {loadError}
        </p>
      )}
      {thread && thread.comments.length === 0 && (
        <p className="text-sm leading-7 text-muted-foreground">No comments yet.</p>
      )}
      {thread && thread.comments.length > 0 && (
        <ol className="flex flex-col divide-y">
          {thread.comments.map((c) => (
            <li key={c.seq} className="flex flex-col py-5 first:pt-0 last:pb-0">
              <div className="flex min-w-0 items-baseline gap-2 text-xs leading-7 text-muted-foreground">
                <span
                  className="min-w-0 truncate text-sm leading-7 font-medium text-foreground"
                  title={c.author.kind === "session" ? c.author.sessionId : undefined}
                >
                  {authorLabel(c.author, ticket.source?.label)}
                </span>
                <time dateTime={c.at} className="shrink-0">
                  {new Date(c.at).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </time>
              </div>
              <Markdown text={c.text} page reading />
            </li>
          ))}
        </ol>
      )}
      <CommentBox ticket={ticket} label={field.label} />
    </FieldFrame>
  );
}

function CommentBox({ ticket, label }: { ticket: Ticket; label: string }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const id = `ticket-${ticket.id}-comment`;
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    postComment(ticket, text).then(
      () => {
        setBusy(false);
        setText("");
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <form onSubmit={submit} className="mt-3 flex flex-col gap-2">
      <label htmlFor={id} className="sr-only">
        Add to {label}
      </label>
      <Textarea
        id={id}
        rows={3}
        className="leading-7 md:text-base"
        maxLength={COMMENT_MAX}
        placeholder={
          ticket.source?.live && ticket.source.owns.comments
            ? `Add a comment (markdown); it is posted in ${ticket.source.label} too…`
            : "Add a comment (markdown)…"
        }
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {error && (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      )}
      <Button type="submit" size="sm" className="self-start" disabled={busy || !text.trim()}>
        {busy && <Spinner />}
        Comment
      </Button>
    </form>
  );
}
