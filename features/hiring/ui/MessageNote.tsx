// A hiring.message call in a chat (T-54): the recruiter asking the requester
// about a candidate's need, or the requester answering, shown as a short note
// under the call; the candidate keeps it with its notes (Hirings).

import type { ToolViewProps } from "@dev-hub/core/client";
import { MessageSquareQuoteIcon } from "lucide-react";
import type { ThreadEntry } from "../contract.ts";

const TO: Record<ThreadEntry["author"], string> = {
  recruiter: "To the requester",
  requester: "To the recruiter",
  person: "Note",
};

export function MessageNote(props: ToolViewProps) {
  if (props.status !== "done" || !props.result) return null;
  let out: { entry?: ThreadEntry; delivered?: boolean };
  try {
    out = JSON.parse(props.result) as typeof out;
  } catch {
    return null;
  }
  if (!out.entry?.text) return null;
  return (
    <div className="mt-1 ml-6 flex max-w-xl min-w-0 gap-2 rounded-md bg-muted px-3 py-2 text-sm">
      <MessageSquareQuoteIcon
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-xs text-muted-foreground">
          {TO[out.entry.author]}
          {out.delivered === false ? " · not delivered: its session isn't there" : ""}
        </p>
        <p className="whitespace-pre-wrap">{out.entry.text}</p>
      </div>
    </div>
  );
}
