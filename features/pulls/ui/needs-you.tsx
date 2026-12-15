// "Needs you · PRs" (pr-attention.md 3): the PRs waiting on the person, at the top of the
// sidebar and as a full list in the center. Each row leads with who must act, as a label in a
// strong tone, then the PR; a click opens the ticket that shows it, else the PR itself.

import {
  layoutStore,
  openView,
  useShownIn,
  type PaneViews,
  type ViewRef,
} from "@dev-hub/core/client";
import { useRef, useSyncExternalStore } from "react";
import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  RowMenus,
  Skeleton,
  SidebarButton,
} from "@dev-hub/core/ui";
import { GitPullRequestIcon } from "lucide-react";
import { ATTENTION_LABELS, ATTENTIONS, type Attention } from "../match.ts";
import type { NeedsYouPr } from "../poller.ts";
import { ATTENTION_LOOK, AttentionLabel, PrCard } from "./pr-card.tsx";
import { reviewActions } from "./review.tsx";
import { retryNeedsYou, rowsOf, useNeedsYou, type NeedsYouRow } from "./needs-you-data.ts";

/** The full list's view, in the center. */
export const NEEDS_YOU_VIEW: ViewRef = { kind: "pulls.needsYou", params: {} };
/**
 * One PR on its own (the ticket page's Pull request tab, without a ticket). `from` names the
 * list it was opened from, which the view leads back to (T-48): `pulls.needsYou` or
 * `pulls.project:<projectId>`.
 */
export const prView = (repo: string, number: number, from?: string): ViewRef => ({
  kind: "pulls.pr",
  params: { repo, number: String(number), ...(from ? { from } : {}) },
});
const ticketView = (id: string): ViewRef => ({ kind: "ticket", params: { id } });

/** The sidebar shows this many; the rest are behind the first row's count. */
export const SIDEBAR_MAX = 5;

const rank = (pr: NeedsYouPr) => ATTENTIONS.indexOf(pr.attention);

/** Where a row goes: its ticket, else the PR (from the full list: with the way back to it). */
export const targetOf = (row: NeedsYouRow, from?: string): ViewRef =>
  row.ticket ? ticketView(row.ticket.id) : prView(row.repo, row.number, from);

const hoverText = (row: NeedsYouRow) =>
  [
    `${ATTENTION_LABELS[row.attention as Exclude<Attention, "none">] ?? ""} · #${row.number} ${row.title}`,
    `${row.repo} · ${row.headBranch}`,
    row.ticket ? `On ${row.ticket.key} in ${row.projectName}` : `No ticket, in ${row.projectName}`,
  ].join("\n");

/** The view a pane shows of this PR, whichever list it was opened from; null for none. */
function prShown(views: PaneViews, pr: { repo: string; number: number }): ViewRef | null {
  return (
    [views.center, views.right].find(
      (v) =>
        v?.kind === "pulls.pr" &&
        v.params.repo === pr.repo &&
        v.params.number === String(pr.number),
    ) ?? null
  );
}

/** One PR's row in the sidebar. */
function SidebarPrRow({ row }: { row: NeedsYouRow }) {
  const button = useRef<HTMLButtonElement>(null);
  const target = targetOf(row);
  // A PR opened from a list carries `from`: still this row's PR, opened as it is shown.
  const read = () => (row.ticket ? null : prShown(layoutStore.getState().views, row));
  const open = useSyncExternalStore(layoutStore.subscribe, read, read);
  const shown = useShownIn(target) !== null || open !== null;
  const look = ATTENTION_LOOK[row.attention as Exclude<Attention, "none">];
  return (
    <RowMenus overlay label={`#${row.number}`} actions={() => reviewActions(row, button.current)}>
      <SidebarButton
        ref={button}
        aria-current={shown ? "page" : undefined}
        title={hoverText(row)}
        onClick={() => openView(open ?? target)}
        icon={<GitPullRequestIcon className={look?.icon} />}
        trailing={<AttentionLabel attention={row.attention} />}
      >
        <span className="text-muted-foreground tabular-nums">#{row.number}</span> {row.title}
      </SidebarButton>
    </RowMenus>
  );
}

/**
 * The sidebar's block: a first row "Needs you · PRs" with the count, opening the full list,
 * then up to five PRs. Nothing while nothing needs the person (or the list isn't loaded).
 */
export function NeedsYouPrs() {
  const list = useNeedsYou();
  const shown = useShownIn(NEEDS_YOU_VIEW) !== null;
  if (list.state !== "ready") return null;
  const rows = rowsOf(list.projects, rank);
  if (rows.length === 0) return null;
  const more = rows.length - SIDEBAR_MAX;
  return (
    <div role="group" aria-label="Pull requests that need you" className="flex flex-col">
      <SidebarButton
        aria-current={shown ? "page" : undefined}
        onClick={() => openView(NEEDS_YOU_VIEW)}
        icon={<GitPullRequestIcon className="text-status-waiting" />}
        trailing={
          <span className="text-xs font-medium text-status-waiting tabular-nums">
            {more > 0 ? `${rows.length} · ${more} more` : rows.length}
          </span>
        }
      >
        <span className="font-medium">Needs you · PRs</span>
      </SidebarButton>
      {rows.slice(0, SIDEBAR_MAX).map((row) => (
        <SidebarPrRow key={`${row.repo}#${row.number}`} row={row} />
      ))}
    </div>
  );
}

/** The full list, in the center: per value, the PRs, each a row that opens its ticket or itself. */
export function NeedsYouView() {
  const list = useNeedsYou();
  return (
    <div className="flex size-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-content flex-col gap-4 px-4 py-4">
          <h1 className="text-lg font-semibold">Pull requests that need you</h1>
          {list.state === "loading" && (
            <div className="flex flex-col gap-2" aria-busy>
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          )}
          {list.state === "error" && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>The list couldn't be read</EmptyTitle>
                <EmptyDescription>{list.message}</EmptyDescription>
              </EmptyHeader>
              <Button variant="outline" size="sm" onClick={retryNeedsYou}>
                Try again
              </Button>
            </Empty>
          )}
          {list.state === "ready" && <Groups rows={rowsOf(list.projects, rank)} />}
        </div>
      </div>
    </div>
  );
}

function Groups({ rows }: { rows: NeedsYouRow[] }) {
  if (rows.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <GitPullRequestIcon />
          </EmptyMedia>
          <EmptyTitle>No pull request needs you</EmptyTitle>
          <EmptyDescription>
            Reviews asked of you or your team, and your own pull requests with changes requested,
            failing checks or ready to merge, show here.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const groups = ATTENTIONS.filter((a) => a !== "none")
    .map((a) => ({ attention: a, rows: rows.filter((r) => r.attention === a) }))
    .filter((g) => g.rows.length > 0);
  return (
    <>
      {groups.map((g) => (
        <section key={g.attention} aria-label={ATTENTION_LABELS[g.attention]}>
          <h2 className="mb-1 flex items-center gap-2 text-sm font-medium">
            <AttentionLabel attention={g.attention} />
            <span className="text-muted-foreground tabular-nums">{g.rows.length}</span>
          </h2>
          <ul className="flex flex-col">
            {g.rows.map((row) => (
              <li key={`${row.repo}#${row.number}`}>
                <PrListRow row={row} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

/** A row of the full list: the PR's card, with its ticket or "No ticket" and the project. */
function PrListRow({ row }: { row: NeedsYouRow }) {
  return (
    <PrCard
      pr={row}
      attention={false}
      projectId={row.projectId}
      namesKey={!row.ticket}
      place={[
        row.ticket ? (
          <span className="font-medium text-foreground">{row.ticket.key}</span>
        ) : (
          "No ticket"
        ),
        row.projectName,
      ]}
      hover={[
        row.ticket
          ? `On ${row.ticket.key} in ${row.projectName}`
          : `No ticket, in ${row.projectName}`,
      ]}
      onOpen={() => openView(targetOf(row, NEEDS_YOU_VIEW.kind))}
    />
  );
}
