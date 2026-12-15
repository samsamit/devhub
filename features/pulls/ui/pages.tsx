// Two center views (pr-attention.md 3, 4): one PR on its own (`pulls.pr`, for a PR no ticket
// shows: the ticket page's Pull request tab without the ticket), and a project's open PRs
// that no ticket shows (`pulls.project`), each with Make a ticket. Each scrolls in one place.
// A PR opened from one of the lists leads back to it (T-48), as Settings' drill-downs do.

import {
  backToView,
  callVerb,
  errorText,
  openView,
  useShownIn,
  type ViewRef,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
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
import { ArrowLeftIcon, ExternalLinkIcon, GitPullRequestIcon, TicketPlusIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { PrView as Pr } from "../match.ts";
import { usePr, usePullsLoad, useStatus } from "./data.ts";
import { NEEDS_YOU_VIEW, prView } from "./needs-you.tsx";
import { PrCard } from "./pr-card.tsx";
import { safeUrl } from "./parts.tsx";
import { PrView } from "./PrView.tsx";

/** The `pulls.project` view of a project. */
export const projectPrsView = (projectId: string) => ({
  kind: "pulls.project",
  params: { projectId },
});
const ticketView = (id: string) => ({ kind: "ticket", params: { id } });

/** `pulls.pr`'s title: its number and title once known. */
export function usePrTitle(params: Record<string, string>): string {
  usePullsLoad();
  const pr = usePr(params.repo, Number(params.number));
  return pr ? `#${pr.number} ${pr.title}` : `#${params.number ?? ""}`;
}

const PROJECT_FROM = "pulls.project:";

/** Where a PR opened from a list leads back to: the list and its name; null for no list. */
export function backOf(from: string | undefined): { label: string; view: ViewRef } | null {
  if (from === NEEDS_YOU_VIEW.kind)
    return { label: "Pull requests that need you", view: NEEDS_YOU_VIEW };
  const projectId = from?.startsWith(PROJECT_FROM) ? from.slice(PROJECT_FROM.length) : "";
  return projectId
    ? { label: "Pull requests without a ticket", view: projectPrsView(projectId) }
    : null;
}

/** One PR, in the view's one scroller; first the way back to the list it came from. */
export function PrPage({ params }: { params: Record<string, string> }) {
  usePullsLoad();
  // Back to the list in the pane this view is in: a step back in the pane's history when
  // the list is what it showed before, so this and the pane's back button agree (T-60).
  const pane = useShownIn({ kind: "pulls.pr", params }) ?? "center";
  const number = Number(params.number);
  if (!params.repo || !Number.isInteger(number)) return null;
  const back = backOf(params.from);
  return (
    // Always its scrollbar's room, so the centred content stays put between a long and a short sub-tab.
    <div className="size-full min-h-0 overflow-y-scroll">
      {back && (
        <div className="px-2 pt-2">
          <Button variant="ghost" size="sm" onClick={() => backToView(back.view, pane)}>
            <ArrowLeftIcon />
            {back.label}
          </Button>
        </div>
      )}
      <PrView
        key={`${params.repo}#${number}:${params.tab ?? ""}:${params.file ?? ""}`}
        repo={params.repo}
        number={number}
        projectId={
          params.from?.startsWith(PROJECT_FROM) ? params.from.slice(PROJECT_FROM.length) : null
        }
        pane={pane}
        tab={params.tab}
        file={params.file}
      />
    </div>
  );
}

type Unmatched =
  | { state: "loading" }
  | { state: "ready"; prs: Pr[]; tickets: boolean }
  | {
      state: "error";
      message: string;
    };

/** A project's open PRs no ticket shows: read on open and after each poll of its repo. */
function useUnmatched(projectId: string) {
  usePullsLoad();
  const status = useStatus(projectId);
  const [state, setState] = useState<Unmatched>({ state: "loading" });
  const read = useCallback(async () => {
    try {
      const out = await callVerb<{ prs: Pr[]; tickets: boolean }>("pulls.unmatched", {
        projectId,
      });
      setState({ state: "ready", ...out });
    } catch (error) {
      setState({ state: "error", message: errorText(error) });
    }
  }, [projectId]);
  // checkedAt moves with every poll that answered: read again then.
  const polled = status?.checkedAt ?? null;
  useEffect(() => {
    void read();
  }, [read, polled]);
  return { state, read, repo: status?.repo ?? null };
}

export function useProjectPrsTitle(params: Record<string, string>): string {
  const status = useStatus(params.projectId ?? "");
  return status?.repo ? `Pull requests · ${status.repo}` : "Pull requests";
}

/** The `pulls.project` view. */
export function ProjectPrs({ params }: { params: Record<string, string> }) {
  const projectId = params.projectId ?? "";
  const { state, read, repo } = useUnmatched(projectId);
  return (
    <div className="@container size-full min-h-0 overflow-y-auto">
      <div className="mx-auto flex max-w-content flex-col gap-3 px-4 py-4">
        <div className="flex flex-col gap-0.5">
          <h1 className="text-lg font-semibold">Pull requests without a ticket</h1>
          <p className="text-sm text-muted-foreground">
            Open pull requests{repo ? ` in ${repo}` : ""} whose branch and title name no ticket.
            Make a ticket to follow one here; it stays a dev-hub ticket.
          </p>
        </div>
        {state.state === "loading" && (
          <div className="flex flex-col gap-2" aria-busy>
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        )}
        {state.state === "error" && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>The pull requests couldn't be read</EmptyTitle>
              <EmptyDescription>{state.message}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" size="sm" onClick={() => void read()}>
                Try again
              </Button>
            </EmptyContent>
          </Empty>
        )}
        {state.state === "ready" && state.prs.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <GitPullRequestIcon />
              </EmptyMedia>
              <EmptyTitle>Every open pull request is on a ticket</EmptyTitle>
              <EmptyDescription>
                A pull request whose branch and title name no ticket shows here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {state.state === "ready" && state.prs.length > 0 && (
          <ul className="flex flex-col divide-y divide-border">
            {state.prs.map((pr) => (
              <li key={pr.number}>
                <UnmatchedRow
                  projectId={projectId}
                  pr={pr}
                  canMake={state.tickets}
                  onMade={() => void read()}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function UnmatchedRow(props: { projectId: string; pr: Pr; canMake: boolean; onMade: () => void }) {
  const { projectId, pr, canMake, onMade } = props;
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = safeUrl(pr.url);
  const make = async () => {
    setMaking(true);
    setError(null);
    try {
      const { ticket } = await callVerb<{ ticket: { id: string } }>("pulls.makeTicket", {
        projectId,
        number: pr.number,
      });
      openView(ticketView(ticket.id));
      onMade();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setMaking(false);
    }
  };
  return (
    <div className="flex flex-col">
      <PrCard
        pr={pr}
        projectId={projectId}
        onOpen={() => openView(prView(pr.repo, pr.number, `${PROJECT_FROM}${projectId}`))}
        actions={
          <>
            {canMake && (
              <Button
                variant="outline"
                size="sm"
                title="Make a dev-hub ticket for this pull request"
                disabled={making}
                onClick={() => void make()}
              >
                {making ? <Spinner /> : <TicketPlusIcon />}
                {/* Its icon alone in a narrow pane; the name stays for screen readers. */}
                <span className="@max-md:sr-only">Make a ticket</span>
              </Button>
            )}
            {url && (
              <Button variant="ghost" size="icon-sm" asChild>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open #${pr.number} on GitHub`}
                  title="Open on GitHub"
                >
                  <ExternalLinkIcon />
                </a>
              </Button>
            )}
          </>
        }
      />
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
