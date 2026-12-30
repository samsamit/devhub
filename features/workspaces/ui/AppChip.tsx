// A workspace's app (workspace-app.md 4): one chip, a dot coloured by state
// and a word. In a ticket page's header (`tickets.header`) a running app's
// chip opens its first URL in a new tab and any other checks again; in the
// Work tab an App line adds the detail, each URL while running and Check
// again; on a card or row (the part `workspaces.app`) the dot and word, a
// running app's a link to its first URL (T-111), and nothing while stopped.
// A colour is never the only signal: the word says the state. Nothing for a ticket whose command reports no app.

import { errorText } from "@dev-hub/core/client";
import { Button, Spinner, cn, type RowAction } from "@dev-hub/core/ui";
import { ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useState, type KeyboardEvent, type MouseEvent } from "react";
import type { AppReading, WorkspaceApp } from "../contract.ts";
import { appStore, checkApp, useApp } from "./app-data.ts";

const LOOK: Record<WorkspaceApp["state"], { word: string; tone: string; pulse?: boolean }> = {
  running: { word: "App running", tone: "text-status-success" },
  starting: { word: "App starting", tone: "text-status-info", pulse: true },
  stopped: { word: "App stopped", tone: "text-status-neutral" },
  failed: { word: "App failed", tone: "text-status-danger" },
};

/** Only http(s) is ever a link, whatever the server let through. */
const safe = (url: string) => /^https?:\/\//i.test(url);

/** The state in words, "(last known)" when the last check failed. */
const wordOf = (r: AppReading & { app: WorkspaceApp }) =>
  `${LOOK[r.app.state].word}${r.current ? "" : " (last known)"}`;

/** The tooltip: the state, the detail, why it isn't current, the URLs. */
function tipOf(r: AppReading & { app: WorkspaceApp }): string {
  return [
    wordOf(r),
    r.app.detail,
    r.current ? null : `Not current: ${r.error ?? "the last check failed"}`,
    ...r.app.urls.filter((u) => safe(u.url)).map((u) => (u.label ? `${u.label}: ${u.url}` : u.url)),
  ]
    .filter(Boolean)
    .join("\n");
}

/** A running app's first web URL; none in any other state. */
const urlOf = (r: AppReading & { app: WorkspaceApp }) =>
  r.app.state === "running" ? r.app.urls.find((u) => safe(u.url)) : undefined;

const openUrl = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

const shown = (r: AppReading | undefined): r is AppReading & { app: WorkspaceApp } => !!r?.app;

function Dot({ r }: { r: AppReading & { app: WorkspaceApp } }) {
  const look = LOOK[r.app.state];
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        look.tone,
        r.current ? "bg-current" : "border border-current",
        look.pulse && r.current && "motion-safe:animate-pulse",
      )}
    />
  );
}

/** The ticket page header's chip: a running app's link, or Check again. */
export function AppHeaderChip({ id }: { id: string; passive: boolean }) {
  const r = useApp(id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!shown(r)) return null;
  const url = urlOf(r);
  const tip = tipOf(r);
  const body = (
    <>
      <Dot r={r} />
      <span className="truncate">{wordOf(r)}</span>
    </>
  );
  const chip = "max-w-48 min-w-0 shrink-0 gap-1.5 font-normal text-muted-foreground";
  if (url) {
    return (
      <Button variant="ghost" size="xs" asChild className={chip}>
        <a
          href={url.url}
          target="_blank"
          rel="noreferrer noopener"
          title={tip}
          aria-label={`${wordOf(r)}: open ${url.url}`}
        >
          {body}
          <ExternalLinkIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        </a>
      </Button>
    );
  }
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        title={`${tip}\nClick to check again`}
        aria-label={`${wordOf(r)}: check again`}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(undefined);
          checkApp(r).then(
            () => setBusy(false),
            (err: unknown) => {
              setBusy(false);
              setError(errorText(err));
            },
          );
        }}
        className={chip}
      >
        {busy ? <Spinner className="size-3" /> : <Dot r={r} />}
        <span className="truncate">{wordOf(r)}</span>
        <RefreshCwIcon className="size-3 shrink-0" aria-hidden />
      </Button>
      {error && (
        <span role="alert" className="max-w-48 truncate text-xs text-status-danger" title={error}>
          Check failed: {error}
        </span>
      )}
    </>
  );
}

/** The Work tab's App line: the state, the detail, each URL while running, and Check again. */
export function AppLine({ ticketId }: { ticketId: string }) {
  const r = useApp(ticketId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!shown(r)) return null;
  const urls = r.app.state === "running" ? r.app.urls.filter((u) => safe(u.url)) : [];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span className="flex shrink-0 items-center gap-1.5" title={tipOf(r)}>
        <Dot r={r} />
        {wordOf(r)}
      </span>
      {r.app.detail && (
        <span className="min-w-0 truncate text-muted-foreground" title={r.app.detail}>
          {r.app.detail}
        </span>
      )}
      {!r.current && (
        <span className="min-w-0 truncate text-status-warning" title={r.error ?? undefined}>
          {r.error ?? "The last check failed"}
        </span>
      )}
      {urls.map((u) => (
        <a
          key={u.url}
          href={u.url}
          target="_blank"
          rel="noreferrer noopener"
          title={u.url}
          className="flex min-w-0 items-center gap-1 text-primary underline-offset-2 hover:underline"
        >
          <span className="truncate">{u.label ?? u.url}</span>
          <ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
        </a>
      ))}
      <Button
        variant="ghost"
        size="xs"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(undefined);
          checkApp(r).then(
            () => setBusy(false),
            (err: unknown) => {
              setBusy(false);
              setError(errorText(err));
            },
          );
        }}
      >
        {busy && <Spinner />}
        Check again
      </Button>
      {error && (
        <span role="alert" className="min-w-0 truncate text-status-danger" title={error}>
          {error}
        </span>
      )}
    </div>
  );
}

/**
 * What tickets passes a part it doesn't draw itself (its `DrawnPartProps`); workspaces never
 * imports tickets, so the shape is repeated here.
 */
type PartProps = {
  id: string;
  passive: boolean;
  form?: "full" | "compact" | "words";
  size?: "xs" | "sm" | "base";
  tone?: string;
};

/**
 * The card's and row's part: the dot and word; nothing while stopped. Running with a web
 * URL it is a link (as pulls' PR chip): a click or Enter opens the first URL in a new tab
 * and stops there, so the card or row (a button) doesn't open the ticket. The chip has no
 * menu of its own, so a right-click reaches the row's, the ticket's. Any other state has
 * nothing to open and stays passive: a click opens the ticket, where Check again is.
 */
export function AppPart({ id, form = "full" }: PartProps) {
  const r = useApp(id);
  if (!shown(r) || r.app.state === "stopped") return null;
  if (form === "words") return <>{wordOf(r)}</>;
  const url = urlOf(r);
  const body = (
    <>
      <Dot r={r} />
      {form === "compact" ? (
        <span className="sr-only">{wordOf(r)}</span>
      ) : (
        <span className="truncate">{wordOf(r)}</span>
      )}
    </>
  );
  const chip = "flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground";
  if (!url) {
    return (
      <span className={chip} title={tipOf(r)}>
        {body}
      </span>
    );
  }
  const open = (e: MouseEvent | KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openUrl(url.url);
  };
  // The card is a button, so this is no nested <a>. Neither Enter nor Space reaches the
  // card or row, where they would open the ticket.
  return (
    <span
      role="link"
      tabIndex={0}
      title={tipOf(r)}
      aria-label={`${wordOf(r)}: open ${url.url}`}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === "Enter") open(e);
        else if (e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      className={cn(
        chip,
        // The ring inside its edge: the row's line clips what is drawn outside it.
        "rounded-sm px-1 outline-none hover:bg-muted hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
    >
      {body}
    </span>
  );
}

/**
 * A ticket menu's entry while its app runs: Open app, the chip's link for those who reach the
 * ticket's row or card as one button (a screen reader hears no link inside it).
 */
export function appActions(ticketId: string): RowAction[] {
  const r = appStore.getState().items.get(ticketId);
  const url = shown(r) ? urlOf(r) : undefined;
  if (!url) return [];
  return [
    {
      type: "item",
      label: `Open app (${url.url})`,
      icon: ExternalLinkIcon,
      onSelect: () => void openUrl(url.url),
    },
  ];
}
