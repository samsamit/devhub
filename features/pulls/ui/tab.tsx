// The ticket page's Pull request tab and its header chip (docs/specs/ticket-page.md 4, 6),
// through core's tab outlet and tickets' `tickets.header` outlet; pulls never imports
// tickets. The tab shows while the ticket has a PR; its mark is the first PR's glyph with
// the checks' dot. The chip in the header, in the card chip's look (T-69), opens the tab.

import { openItemTab, type PaneId } from "@dev-hub/core/client";
import { Button, NativeSelect, NativeSelectOption, cn } from "@dev-hub/core/ui";
import { useState } from "react";
import { chipLook, spoken } from "./chip.tsx";
import { PrHover } from "./pr-hover.tsx";
import { ChipIcon } from "./status-icon.tsx";
import { usePr, useMatch, usePullsLoad } from "./data.ts";
import { PrGlyph, lineOf, useFirst } from "./marks.tsx";
import { PrView } from "./PrView.tsx";
import { ReviewMenu } from "./review.tsx";

/** The tab's id in core's tab outlet. */
export const PR_TAB = "pulls.pr";

/** The tab's hook: whether the ticket has a PR. */
export function useHasPr(ticketId: string): boolean {
  usePullsLoad();
  return useMatch("ticket", ticketId) !== undefined;
}

/** The tab's mark: the first PR's glyph, in its state's tone, with the checks' dot. */
export function PrTabMark({ id }: { id: string; passive: boolean }) {
  const first = useFirst("ticket", id);
  if (!first) return null;
  const text = lineOf(first.pr, first.more);
  return (
    <span role="img" aria-label={text} title={text} className="flex items-center">
      <PrGlyph pr={first.pr} />
    </span>
  );
}

/** In the page's header: `#2499 open`, in the card chip's colour and icon with its hover card, opening the tab. */
export function PrHeaderChip({ id }: { id: string; passive: boolean }) {
  const first = useFirst("ticket", id);
  if (!first) return null;
  const { pr, more, projectId } = first;
  const text = lineOf(pr, more);
  const { look, hover, mark, words } = chipLook(pr);
  return (
    <ReviewMenu pr={{ repo: pr.repo, number: pr.number, projectId, pane: "center" }}>
      <PrHover pr={pr}>
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Pull request ${spoken(pr, text, words)}; show it`}
          onClick={() => openItemTab("ticket", id, PR_TAB)}
          className={cn(
            "h-5 shrink-0 gap-1 rounded-full px-1.5 font-normal tabular-nums hover:underline",
            look,
            hover,
          )}
        >
          <ChipIcon mark={mark} />
          <span>{`#${pr.number} ${pr.state}`}</span>
          {more > 0 && <span className="opacity-70">{` +${more}`}</span>}
        </Button>
      </PrHover>
    </ReviewMenu>
  );
}

/** The tab's panel: a picker when the ticket has several PRs, then the PR. */
export function PrPanel({ id, pane }: { id: string; pane: PaneId }) {
  usePullsLoad();
  const match = useMatch("ticket", id);
  const [picked, setPicked] = useState<number>();
  if (!match) return null;
  const number = picked !== undefined && match.prs.includes(picked) ? picked : match.prs[0]!;
  return (
    <div className="flex min-w-0 flex-col">
      {match.prs.length > 1 && (
        <div className="flex items-center gap-2 px-4 pt-3 text-sm">
          <NativeSelect
            size="sm"
            aria-label="Pull request"
            value={String(number)}
            onChange={(e) => setPicked(Number(e.target.value))}
            className="max-w-full min-w-0"
          >
            {match.prs.map((n) => (
              <PickerOption key={n} repo={match.repo} number={n} />
            ))}
          </NativeSelect>
          <span className="shrink-0 text-xs text-muted-foreground">
            {match.prs.length} pull requests
          </span>
        </div>
      )}
      <PrView
        key={number}
        repo={match.repo}
        number={number}
        projectId={match.projectId}
        pane={pane}
      />
    </div>
  );
}

function PickerOption({ repo, number }: { repo: string; number: number }) {
  const pr = usePr(repo, number);
  return (
    <NativeSelectOption value={String(number)}>
      {pr ? `#${number} ${pr.state} · ${pr.title}` : `#${number}`}
    </NativeSelectOption>
  );
}
