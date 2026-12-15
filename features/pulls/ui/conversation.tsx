// The Conversation sub-tab (docs/specs/ticket-page.md 6.2): the PR's description, then one
// timeline by time: comments, reviews with the review threads they started, commits pushed,
// force-pushes, labels and state changes. A review thread shows its file and line, the last
// lines of its diff hunk as code, its comments, and whether it is resolved or outdated;
// resolved threads fold. All text is GitHub's: shown as text or safe Markdown.

import {
  Button,
  CodeBlock,
  CodeBlockContent,
  CodeBlockLine,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  cn,
} from "@dev-hub/core/ui";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleDotIcon,
  EyeIcon,
  GitCommitHorizontalIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  MessageSquareIcon,
  RepeatIcon,
  TagIcon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import type { PrDetail, ReviewThread, TimelineItem } from "../detail-types.ts";
import { COLUMN, GitHubText, Time, Who, safeUrl } from "./parts.tsx";
import { CommentBox, ThreadActions } from "./writes.tsx";

/** How many lines of a thread's diff hunk show above its comments, as on GitHub. */
const HUNK_LINES = 6;

export function Conversation({ detail }: { detail: PrDetail }) {
  const threads = new Map(detail.threads.map((t) => [t.id, t]));
  const placed = new Set(
    detail.timeline.flatMap((item) => (item.kind === "review" ? item.threads : [])),
  );
  const loose = detail.threads.filter((t) => !placed.has(t.id));
  const commits = new Map(detail.commits.map((c) => [c.oid, c]));
  return (
    <div className={cn(COLUMN, "flex min-w-0 flex-col gap-4 px-4 py-4")}>
      <Card
        head={
          <>
            <Who actor={detail.pr.author} /> opened it <Time iso={detail.pr.createdAt} />
          </>
        }
      >
        <GitHubText text={detail.body} empty="No description." />
      </Card>
      {detail.capped.includes("timeline") && (
        <p className="text-xs text-muted-foreground">
          The latest 100 events; earlier ones are on GitHub.
        </p>
      )}
      <ol className="flex min-w-0 flex-col gap-3">
        {detail.timeline.map((item) => (
          <li key={item.id} className="min-w-0">
            <Item item={item} threads={threads} commits={commits} />
          </li>
        ))}
      </ol>
      {loose.length > 0 && (
        <section aria-label="Other review threads" className="flex flex-col gap-3">
          <h4 className="text-sm font-medium">Review threads</h4>
          {loose.map((t) => (
            <Thread key={t.id} thread={t} />
          ))}
        </section>
      )}
      <CommentBox />
    </div>
  );
}

function Card({ head, children, tone }: { head: ReactNode; children?: ReactNode; tone?: string }) {
  return (
    <article className={cn("min-w-0 rounded-lg border", tone)}>
      <header className="flex min-w-0 flex-wrap items-center gap-1 border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        {head}
      </header>
      {children && <div className="min-w-0 px-3 py-2">{children}</div>}
    </article>
  );
}

/** A line in the timeline: an icon and what happened. */
function Event({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start gap-2 px-1 text-xs text-muted-foreground">
      <span className="mt-0.5 shrink-0" aria-hidden>
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5">{children}</div>
    </div>
  );
}

const REVIEW = {
  approved: { words: "approved these changes", tone: "text-status-success", Icon: CheckIcon },
  changesRequested: { words: "requested changes", tone: "text-status-danger", Icon: XIcon },
  commented: { words: "reviewed", tone: "text-muted-foreground", Icon: EyeIcon },
  dismissed: {
    words: "left a review, since dismissed",
    tone: "text-muted-foreground",
    Icon: EyeIcon,
  },
  pending: { words: "started a review", tone: "text-muted-foreground", Icon: EyeIcon },
} as const;

const STATE_EVENT = {
  merged: { words: "merged it", Icon: GitMergeIcon, tone: "text-status-info" },
  closed: { words: "closed it", Icon: GitPullRequestClosedIcon, tone: "text-status-danger" },
  reopened: { words: "reopened it", Icon: CircleDotIcon, tone: "text-status-success" },
  ready: { words: "marked it ready for review", Icon: EyeIcon, tone: "" },
  draft: { words: "made it a draft", Icon: CircleDotIcon, tone: "" },
  reviewRequested: { words: "asked for a review from", Icon: UserPlusIcon, tone: "" },
} as const;

function Item(props: {
  item: TimelineItem;
  threads: Map<string, ReviewThread>;
  commits: Map<string, PrDetail["commits"][number]>;
}) {
  const { item, threads, commits } = props;
  switch (item.kind) {
    case "comment":
      return (
        <Card
          head={
            <>
              <MessageSquareIcon className="size-3.5" aria-hidden />
              <Who actor={item.author} /> commented <Time iso={item.at} />
            </>
          }
        >
          <GitHubText text={item.body} />
        </Card>
      );
    case "review": {
      const look = REVIEW[item.state];
      const own = item.threads.flatMap((id) => threads.get(id) ?? []);
      return (
        <div className="flex min-w-0 flex-col gap-2">
          <Event icon={<look.Icon className={cn("size-3.5", look.tone)} />}>
            <Who actor={item.author} /> <span className={look.tone}>{look.words}</span>{" "}
            <Time iso={item.at} />
          </Event>
          {item.body.trim() && (
            <Card head={<>Review comment</>}>
              <GitHubText text={item.body} />
            </Card>
          )}
          {own.map((t) => (
            <div key={t.id} className="ms-5 min-w-0">
              <Thread thread={t} />
            </div>
          ))}
        </div>
      );
    }
    case "commits":
      return (
        <Event icon={<GitCommitHorizontalIcon className="size-3.5" />}>
          <span>
            <Who actor={item.author} /> pushed {item.oids.length} commit
            {item.oids.length === 1 ? "" : "s"} <Time iso={item.at} />
          </span>
          <ul className="flex w-full min-w-0 flex-col">
            {item.oids.map((oid) => {
              const c = commits.get(oid);
              return (
                <li key={oid} className="flex min-w-0 gap-2">
                  <code className="shrink-0 font-mono">{c?.short ?? oid.slice(0, 7)}</code>
                  <span className="truncate text-foreground" title={c?.headline}>
                    {c?.headline ?? ""}
                  </span>
                </li>
              );
            })}
          </ul>
        </Event>
      );
    case "forcePush":
      return (
        <Event icon={<RepeatIcon className="size-3.5" />}>
          <Who actor={item.author} /> force-pushed from{" "}
          <code className="font-mono">{item.before.slice(0, 7)}</code> to{" "}
          <code className="font-mono">{item.after.slice(0, 7)}</code> <Time iso={item.at} />
        </Event>
      );
    case "label":
      return (
        <Event icon={<TagIcon className="size-3.5" />}>
          <Who actor={item.author} /> {item.added ? "added" : "removed"} the label
          <span className="rounded-full border px-1.5 text-foreground">{item.name}</span>
          <Time iso={item.at} />
        </Event>
      );
    case "state": {
      const look = STATE_EVENT[item.change];
      return (
        <Event icon={<look.Icon className={cn("size-3.5", look.tone)} />}>
          <Who actor={item.author} /> {look.words}
          {item.subject && <span className="font-medium text-foreground">{item.subject}</span>}
          <Time iso={item.at} />
        </Event>
      );
    }
  }
}

/** The last lines of a thread's hunk, each as an added, removed or context line. */
function hunkLines(hunk: string): { text: string; variant: "added" | "removed" | "default" }[] {
  const lines = hunk.split("\n").filter((l) => !l.startsWith("@@"));
  return lines.slice(-HUNK_LINES).map((l) => ({
    text: l.slice(1),
    variant: l.startsWith("+") ? "added" : l.startsWith("-") ? "removed" : "default",
  }));
}

/** A review thread; `hunk: false` where its code shows already (Files changed). */
export function Thread({ thread, hunk = true }: { thread: ReviewThread; hunk?: boolean }) {
  const where = `${thread.path}${(thread.line ?? thread.originalLine) ? `:${thread.line ?? thread.originalLine}` : ""}`;
  const body = (
    <div className="flex min-w-0 flex-col">
      {hunk && thread.diffHunk && (
        <CodeBlock size="sm" className="rounded-none border-b">
          {/* Grows with its lines; only sideways may it scroll (ticket-page.md 2). */}
          <CodeBlockContent className="overflow-y-hidden">
            {hunkLines(thread.diffHunk).map((l, i) => (
              <CodeBlockLine key={i} variant={l.variant}>
                {l.text || " "}
              </CodeBlockLine>
            ))}
          </CodeBlockContent>
        </CodeBlock>
      )}
      <ol className="flex min-w-0 flex-col divide-y">
        {thread.comments.map((c) => (
          <li key={c.id} className="flex min-w-0 flex-col gap-1 px-3 py-2">
            <span className="text-xs text-muted-foreground">
              <Who actor={c.author} /> <Time iso={c.createdAt} />
            </span>
            <GitHubText text={c.body} />
          </li>
        ))}
      </ol>
      {thread.moreComments && (
        <p className="px-3 pb-2 text-xs text-muted-foreground">More replies are on GitHub.</p>
      )}
      <ThreadActions thread={thread} />
    </div>
  );
  const first = safeUrl(thread.comments[0]?.url);
  const head = (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <code className="min-w-0 truncate font-mono text-foreground" title={where}>
        {where}
      </code>
      {thread.outdated && (
        <span className="shrink-0 rounded-full bg-status-warning-soft px-1.5 text-status-warning">
          Outdated
        </span>
      )}
      {thread.resolved && (
        <span className="shrink-0 rounded-full bg-status-success-soft px-1.5 text-status-success">
          Resolved
        </span>
      )}
      {first && (
        <a
          href={first}
          target="_blank"
          rel="noreferrer noopener"
          className="ms-auto shrink-0 underline-offset-2 hover:text-foreground hover:underline"
        >
          On GitHub
        </a>
      )}
    </span>
  );
  if (!thread.resolved) {
    return (
      <article
        aria-label={`Review thread on ${where}`}
        className="min-w-0 overflow-hidden rounded-lg border"
      >
        <header className="flex min-w-0 items-center gap-1 border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          {head}
        </header>
        {body}
      </article>
    );
  }
  return (
    <Collapsible asChild>
      <article
        aria-label={`Review thread on ${where}`}
        className="min-w-0 overflow-hidden rounded-lg border"
      >
        <header className="flex min-w-0 items-center gap-1 bg-muted/40 px-1.5 py-1 text-xs text-muted-foreground">
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="group"
              aria-label={`Show the resolved thread on ${where}`}
            >
              <ChevronRightIcon className="transition-transform group-aria-expanded:rotate-90" />
            </Button>
          </CollapsibleTrigger>
          {head}
        </header>
        <CollapsibleContent className="border-t">{body}</CollapsibleContent>
      </article>
    </Collapsible>
  );
}
