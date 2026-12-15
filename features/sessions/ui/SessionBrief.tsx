// The session's brief (T-63), shown to the person as it went into the
// session's system prompt at its last launch: read-only, fetched when opened
// (sessions.brief), and again when a new launch builds another (briefAt).

import { callVerb, errorText } from "@dev-hub/core/client";
import {
  Button,
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  Skeleton,
} from "@dev-hub/core/ui";
import { ScrollTextIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { SessionSummary } from "../chat.ts";

type Brief = { text: string; at: string };
type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; brief: Brief | null };

/** `2026-12-14 10:12` in the person's own time. */
const when = (at: string) =>
  new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function SessionBrief({ session }: { session: SessionSummary }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const at = session.briefAt ?? null;

  useEffect(() => {
    if (!open || !at) return;
    let live = true;
    setState({ kind: "loading" });
    callVerb<{ brief: Brief | null }>("sessions.brief", { id: session.id })
      .then((out) => live && setState({ kind: "ready", brief: out.brief }))
      .catch((error: unknown) => live && setState({ kind: "error", message: errorText(error) }));
    return () => {
      live = false;
    };
  }, [open, at, session.id, attempt]);

  if (!at) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="-my-1 text-muted-foreground"
          title="What dev-hub added to this session's system prompt"
        >
          <ScrollTextIcon data-icon="inline-start" />
          Brief
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 sm:w-lg">
        <PopoverHeader>
          <PopoverTitle>Session brief</PopoverTitle>
          <PopoverDescription>
            What dev-hub told Claude about this session's ticket or room when it last started (
            {when(at)}). Claude keeps it for the whole session, also when it shortens a long
            conversation. dev-hub writes it again at every start; agents can't change it.
          </PopoverDescription>
        </PopoverHeader>
        {state.kind === "loading" ? (
          <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading the brief">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : state.kind === "error" ? (
          <div className="flex flex-col items-start gap-2 text-sm">
            <p className="text-status-danger">Couldn't read the brief: {state.message}</p>
            <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </Button>
          </div>
        ) : state.brief ? (
          <CodeBlock size="sm">
            <CodeBlockHeader>
              <CodeBlockTitle>As dev-hub wrote it</CodeBlockTitle>
              <CodeBlockActions>
                <CodeBlockCopyButton value={state.brief.text} aria-label="Copy the brief" />
              </CodeBlockActions>
            </CodeBlockHeader>
            <CodeBlockContent wrap className="max-h-80">
              {state.brief.text}
            </CodeBlockContent>
          </CodeBlock>
        ) : (
          <p className="text-sm text-muted-foreground">This session launched without a brief.</p>
        )}
      </PopoverContent>
    </Popover>
  );
}
