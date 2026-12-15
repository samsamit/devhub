// One PR as GitHub's PR page shows it (docs/specs/ticket-page.md 6.2): its header (number,
// title, state, base ← head, author, times, mergeability, checks and review, Open on
// GitHub, Refresh), then the sub-tabs Conversation, Commits, Checks and Files changed. It scrolls in the
// ticket page's one scroller: the sub-tab bar sticks to its top, nothing scrolls down on
// its own. Everything from GitHub is shown as text or through core's Markdown in its
// external mode; links open only when they are https.

import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Skeleton,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
} from "@dev-hub/core/ui";
import type { PaneId } from "@dev-hub/core/client";
import { ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type { PrDetail, PrHeader } from "../detail-types.ts";
import { REVIEW_WORDS, ago } from "../match.ts";
import { Checks, checksCount } from "./checks.tsx";
import { Commits } from "./commits.tsx";
import { Conversation } from "./conversation.tsx";
import { usePrDetail } from "./detail-data.ts";
import { FilesChanged } from "./files.tsx";
import { isOpen, ProposedActions, type ShowProposal } from "./proposed.tsx";
import { usePrProposals, useProposalsLoad } from "./proposals-data.ts";
import { PrSessions, ReviewInSession } from "./review.tsx";
import { MergeButton, ReviewButton, WriteTarget } from "./writes.tsx";
import { COLUMN, Who, safeUrl, Time } from "./parts.tsx";
import { STATE_WORDS } from "./pr-card.tsx";

const CHECKS_WORDS = {
  passing: { label: "Checks passing", tone: "text-status-success" },
  failing: { label: "Checks failing", tone: "text-status-danger" },
  running: { label: "Checks running", tone: "text-status-warning" },
  none: { label: "No checks", tone: "text-muted-foreground" },
} as const;

const MERGE_WORDS: Record<PrHeader["mergeable"], { label: string; tone: string }> = {
  mergeable: { label: "No conflicts", tone: "text-muted-foreground" },
  conflicting: { label: "Conflicts with the base", tone: "text-status-danger" },
  unknown: { label: "Checking for conflicts", tone: "text-muted-foreground" },
};

/** The sub-tabs a link may open (`tab=files`). */
const TABS = ["conversation", "commits", "checks", "files"] as const;

export function PrView({
  repo,
  number,
  tab,
  file,
  projectId,
  pane,
}: {
  repo: string;
  number: number;
  /** The project it is shown for, when that is known: a session started from it runs there. */
  projectId?: string | null;
  /** The pane it is in: a session started from it opens in the other. */
  pane: PaneId;
  /** The sub-tab to open on (the `tab` of a `pulls.pr` view); Conversation when none. */
  tab?: string;
  /** With the Files tab: the file to scroll to. */
  file?: string;
}) {
  const state = usePrDetail(repo, number);
  if (state.state === "loading") {
    return (
      <div className={cn(COLUMN, "flex flex-col gap-3 px-4 py-4")} aria-busy>
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-24" />
      </div>
    );
  }
  if (state.state === "error") {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>The pull request didn't load</EmptyTitle>
          <EmptyDescription>{state.message}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={state.refresh}>
            Retry
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <Loaded
      tab={tab}
      file={file}
      projectId={projectId}
      pane={pane}
      detail={state.value}
      reading={state.reading}
      error={state.error}
      refresh={state.refresh}
    />
  );
}

function Loaded(props: {
  tab?: string;
  file?: string;
  projectId?: string | null;
  pane: PaneId;
  detail: PrDetail;
  reading: boolean;
  error: string | null;
  refresh: () => void;
}) {
  const { detail, reading, error, refresh } = props;
  const { pr } = detail;
  const [tab, setTab] = useState<string>(TABS.find((t) => t === props.tab) ?? "conversation");
  // Counts Refresh presses, for the parts that read on their own (Files changed).
  const [refreshed, setRefreshed] = useState(0);
  const proposalsLoad = useProposalsLoad();
  const proposals = usePrProposals(pr.repo, pr.number);
  const proposed = proposals.filter(isOpen).length;
  const [show, setShow] = useState<ShowProposal | null>(null);
  const openProposal = useCallback((id: string) => {
    setTab("conversation");
    setShow({ id });
  }, []);
  const pickTab = (next: string) => {
    setShow(null);
    setTab(next);
  };
  const url = safeUrl(pr.url);
  const failing = detail.checks.filter((c) => c.outcome === "failing").length;
  const target = useMemo(
    () => ({ repo: pr.repo, number: pr.number, refresh }),
    [pr.repo, pr.number, refresh],
  );
  return (
    <WriteTarget value={target}>
      <div className="flex min-w-0 flex-col">
        <header className="flex max-w-content-wide min-w-0 flex-col gap-2 px-4 pt-4 pb-3">
          <h3 className="min-w-0 text-base font-medium break-words">
            {pr.title} <span className="font-normal text-muted-foreground">#{pr.number}</span>
          </h3>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
            <span
              className={cn("rounded-full px-2 py-0.5 font-medium", STATE_WORDS[pr.state].tone)}
            >
              {STATE_WORDS[pr.state].label}
            </span>
            {/* Wraps on a narrow pane; a long branch truncates within the line, its name on hover. */}
            <span className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-muted-foreground">
              <Who actor={pr.author} />
              <span>wants to merge into</span>
              <code
                className="max-w-full min-w-0 truncate rounded bg-muted px-1 font-mono"
                title={pr.baseBranch}
              >
                {pr.baseBranch}
              </code>
              <span>from</span>
              <code
                className="max-w-full min-w-0 truncate rounded bg-muted px-1 font-mono"
                title={pr.headBranch}
              >
                {pr.headBranch}
              </code>
            </span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
            <span className={CHECKS_WORDS[pr.checks].tone}>
              {CHECKS_WORDS[pr.checks].label}
              {failing > 0 && ` (${failing} failed)`}
            </span>
            {pr.review !== "none" && (
              <span
                className={
                  pr.review === "approved"
                    ? "text-status-success"
                    : pr.review === "changesRequested"
                      ? "text-status-danger"
                      : "text-status-waiting"
                }
              >
                {cap(REVIEW_WORDS[pr.review])}
              </span>
            )}
            {(pr.state === "open" || pr.state === "draft") && (
              <span className={MERGE_WORDS[pr.mergeable].tone}>
                {MERGE_WORDS[pr.mergeable].label}
              </span>
            )}
            <span className="text-muted-foreground">
              Opened <Time iso={pr.createdAt} /> · updated <Time iso={pr.updatedAt} />
            </span>
            <span className="text-muted-foreground tabular-nums">
              <span className="text-status-success">+{pr.additions}</span>{" "}
              <span className="text-status-danger">−{pr.deletions}</span> in {pr.changedFiles} file
              {pr.changedFiles === 1 ? "" : "s"}
            </span>
            <span className="ms-auto flex flex-wrap items-center justify-end gap-1">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  refresh();
                  setRefreshed((n) => n + 1);
                }}
                disabled={reading}
                title={`Read from GitHub ${ago(detail.readAt, Date.now())}`}
              >
                {reading ? <Spinner /> : <RefreshCwIcon />}
                Refresh
              </Button>
              <ReviewInSession
                pr={{
                  repo: pr.repo,
                  number: pr.number,
                  projectId: props.projectId,
                  pane: props.pane === "center" ? "right" : "center",
                }}
              />
              <ReviewButton />
              <MergeButton pr={pr} />
              {url && (
                <Button variant="outline" size="xs" asChild>
                  <a href={url} target="_blank" rel="noreferrer noopener">
                    Open on GitHub
                    <ExternalLinkIcon />
                  </a>
                </Button>
              )}
            </span>
          </div>
          <PrSessions repo={pr.repo} number={pr.number} />
          {(error || detail.stale) && (
            <p
              role={error ? "alert" : undefined}
              className={cn("text-xs", error ? "text-status-danger" : "text-muted-foreground")}
            >
              {error ?? `Shown from ${ago(detail.readAt, Date.now())}: ${detail.stale}`}
            </p>
          )}
        </header>
        <Tabs value={tab} onValueChange={pickTab} className="gap-0">
          {/* Sticks to the top of the page's one scroller; scrolls sideways when narrow. Like
              the header it stays left; only the tabs' content is centred (T-80). */}
          <div className="no-scrollbar sticky top-0 z-10 overflow-x-auto border-y bg-background">
            <div className="min-w-max px-2">
              <TabsList variant="line" aria-label="Pull request" className="h-9">
                <TabsTrigger value="conversation" className="flex-none px-2">
                  Conversation
                  <Count
                    n={
                      detail.timeline.filter((t) => t.kind === "comment" || t.kind === "review")
                        .length
                    }
                  />
                  {proposed > 0 && (
                    <span className="text-xs text-status-waiting tabular-nums">
                      {proposed} proposed
                    </span>
                  )}
                </TabsTrigger>
                <TabsTrigger value="commits" className="flex-none px-2">
                  Commits
                  <Count n={pr.commitCount} />
                </TabsTrigger>
                <TabsTrigger value="checks" className="flex-none px-2">
                  Checks
                  <Count n={checksCount(detail.checks)} danger={failing > 0} />
                </TabsTrigger>
                <TabsTrigger value="files" className="flex-none px-2">
                  Files changed
                  <Count n={pr.changedFiles} />
                </TabsTrigger>
              </TabsList>
            </div>
          </div>
          <TabsContent value="conversation" className="flex-none">
            <div className={cn(COLUMN, "px-4 pt-4 empty:hidden")}>
              <ProposedActions proposals={proposals} load={proposalsLoad} show={show} />
            </div>
            <Conversation detail={detail} />
          </TabsContent>
          <TabsContent value="commits" className="flex-none">
            <Commits detail={detail} />
          </TabsContent>
          <TabsContent value="checks" className="flex-none">
            <Checks detail={detail} />
          </TabsContent>
          <TabsContent value="files" className="flex-none">
            <FilesChanged
              detail={detail}
              refreshed={refreshed}
              focus={props.file}
              proposals={proposals}
              onProposal={openProposal}
            />
          </TabsContent>
        </Tabs>
      </div>
    </WriteTarget>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Count({ n, danger }: { n: number; danger?: boolean }) {
  if (n === 0) return null;
  return (
    <span
      className={cn(
        "text-xs tabular-nums",
        danger ? "text-status-danger" : "text-muted-foreground",
      )}
    >
      {n}
    </span>
  );
}
