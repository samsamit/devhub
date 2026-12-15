// A synced ticket's unsent edits (docs/specs/connectors.md 13.2), on tickets'
// `tickets.ticket` outlet in the ticket page's Work tab: each edit that
// didn't go to its source (named by the link's label), why, who made it, and Send (or Send anyway, for a
// conflict) and Drop, the user's own. Nothing for a ticket with none.

import { errorText, nameLabel } from "@dev-hub/core/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Spinner,
  cn,
} from "@dev-hub/core/ui";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import type { Unsent } from "../contract.ts";
import { dropUnsent, sendUnsent, useConnectorsLoad, useSourceLabel, useUnsent } from "./data.ts";

const STATUS: Record<
  Unsent["status"],
  { label: (source: string) => string; tone: string; send: string }
> = {
  waiting: {
    label: (s) => `Waiting for ${s}`,
    tone: "bg-status-info-soft text-status-info",
    send: "Send now",
  },
  refused: {
    label: (s) => `${s} refused it`,
    tone: "bg-status-danger-soft text-status-danger",
    send: "Send again",
  },
  conflict: {
    label: (s) => `${s} changed it too`,
    tone: "bg-status-warning-soft text-status-warning",
    send: "Send anyway…",
  },
  detached: {
    label: () => "Edited while detached",
    tone: "bg-status-warning-soft text-status-warning",
    send: "Send anyway…",
  },
};
/** The statuses whose Send goes over the source's value, so it asks first. */
const OVER = new Set<Unsent["status"]>(["conflict", "detached"]);

const WHO: Record<string, string> = {
  person: "You",
  lead: "The lead",
  session: "A session",
  agent: "An agent",
  trigger: "A trigger",
};

/** Who made it and when, in one short line. */
function madeBy(u: Unsent): string {
  const who =
    u.author.kind === "session" && u.author.title
      ? `Session "${u.author.title}"`
      : (WHO[u.author.kind] ?? "Someone");
  return `${who}, ${new Date(u.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
}

/** The one name the unsent state goes by, on the page, the card and the mark. */
export const unsentText = (n: number) => (n === 1 ? "1 unsent edit" : `${n} unsent edits`);

/**
 * The values an edit holds, one part each, with the source's value it would
 * replace where that is known (a conflict, an edit kept on re-attach).
 */
function lines(u: Unsent): { label: string; value: string; theirs?: string }[] {
  const c = u.change;
  const over = OVER.has(u.status);
  const shown = (v: string | null | undefined) => (v ? v : "(empty)");
  return [
    ...(c.title !== undefined
      ? [{ label: "Title", value: c.title, ...(over ? { theirs: shown(u.before.title) } : {}) }]
      : []),
    ...(c.state !== undefined
      ? [
          {
            label: "State",
            value: nameLabel(c.state),
            ...(over ? { theirs: u.before.state ? nameLabel(u.before.state) : "(empty)" } : {}),
          },
        ]
      : []),
    ...Object.entries(c.fields ?? {}).map(([name, value]) => ({
      label: name,
      value: value ?? "(cleared)",
      ...(over ? { theirs: shown(u.before.fields[name]) } : {}),
    })),
    ...(c.comment !== undefined ? [{ label: "Comment", value: c.comment }] : []),
  ];
}

export function UnsentEdits({ id }: { id: string }) {
  useConnectorsLoad();
  const unsent = useUnsent(id);
  const source = useSourceLabel(unsent?.[0]?.projectId ?? "") ?? "the source";
  if (!unsent || unsent.length === 0) return null;
  return (
    <section
      aria-labelledby={`unsent-${id}`}
      className="flex flex-col gap-2 rounded-lg border bg-status-warning-soft/40 p-3 text-sm"
    >
      <h3 id={`unsent-${id}`} className="font-medium">
        {unsentText(unsent.length)}
      </h3>
      <ul className="flex flex-col gap-2">
        {unsent.map((u) => (
          <UnsentRow key={u.id} unsent={u} source={source} />
        ))}
      </ul>
    </section>
  );
}

function UnsentRow({ unsent: u, source }: { unsent: Unsent; source: string }) {
  const [busy, setBusy] = useState<"send" | "drop">();
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState<"send" | "drop">();
  const status = STATUS[u.status];
  const act = (what: "send" | "drop") => {
    setAsking(undefined);
    setBusy(what);
    setError(undefined);
    (what === "send" ? sendUnsent(u) : dropUnsent(u))
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusy(undefined));
  };
  return (
    <li className="flex flex-col gap-1 rounded-md border bg-background p-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant="outline" className={cn("border-transparent", status.tone)}>
          {status.label(source)}
        </Badge>
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={u.at}>
          {madeBy(u)}
        </span>
        <div className="ml-auto flex gap-1">
          <Button
            variant="outline"
            size="xs"
            disabled={busy !== undefined}
            onClick={() => (OVER.has(u.status) ? setAsking("send") : act("send"))}
          >
            {busy === "send" && <Spinner />}
            {status.send}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={busy !== undefined}
            onClick={() => setAsking("drop")}
          >
            {busy === "drop" && <Spinner />}
            Drop…
          </Button>
        </div>
      </div>
      <dl className="flex flex-col gap-1 text-sm">
        {lines(u).map((l) => (
          <div key={l.label} className="flex min-w-0 flex-col">
            <dt className="text-xs text-muted-foreground">{l.label}</dt>
            <dd className="line-clamp-3 break-words whitespace-pre-line" title={l.value}>
              {l.theirs !== undefined && <span className="text-muted-foreground">Yours: </span>}
              {l.value}
            </dd>
            {l.theirs !== undefined && (
              <dd className="line-clamp-3 break-words whitespace-pre-line" title={l.theirs}>
                <span className="text-muted-foreground">{source} now: </span>
                {l.theirs}
              </dd>
            )}
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">{u.reason}</p>
      {error && (
        <p role="alert" className="text-xs text-status-danger">
          {error}
        </p>
      )}
      <AlertDialog
        open={asking !== undefined}
        onOpenChange={(open) => !open && setAsking(undefined)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {asking === "drop" ? "Drop this edit?" : `Send it over ${source}'s change?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {asking === "drop"
                ? `It never goes to ${source}, and ${u.key} keeps ${source}'s values. This can't be undone.`
                : `${u.status === "detached" ? `This was edited here while ${u.key} was detached, and ${u.key} now shows ${source}'s value.` : `${u.key}'s ${u.parts.join(", ")} changed in ${source} since this edit was made.`} Sending it replaces ${source}'s value with this one, for everyone who uses it.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant={asking === "drop" ? "destructive" : "default"}
              onClick={() => act(asking ?? "drop")}
            >
              {asking === "drop" ? "Drop" : "Send anyway"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/** On a synced ticket's card (tickets' `tickets.card`): that an edit of it isn't in its source yet. */
export function UnsentCardMark({ id }: { id: string }) {
  useConnectorsLoad();
  const unsent = useUnsent(id);
  const source = useSourceLabel(unsent?.[0]?.projectId ?? "") ?? "the source";
  const n = unsent?.length ?? 0;
  if (n === 0) return null;
  const text = unsentText(n);
  return (
    <span
      className="flex min-w-0 items-center gap-1 text-xs text-status-warning"
      title={`${text}: not in ${source} yet; see the ticket`}
    >
      <TriangleAlertIcon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{text}</span>
    </span>
  );
}
