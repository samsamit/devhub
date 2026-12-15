// Lines of a file in a PR (`pulls.lines`, code-references.md 3): what a `pr` chip with a file
// opens in the right pane. The file as it was at a commit (pulls.fileAt), the cited lines
// with a little around them, + and − on the lines the PR changes, and the old side as the
// patch holds it (sparse, ⋯ where lines aren't shown). Everything in it was written by
// other people: shown as text, every name through visible().

import {
  formatLineRange,
  formatMention,
  focusPane,
  openView,
  pickable,
  visible,
  type LineRange,
  type PaneId,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  CodeExcerpt,
  CodeExcerptBar,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Skeleton,
  languageOf,
} from "@dev-hub/core/ui";
import { ExternalLinkIcon, TriangleAlertIcon } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { checkPath } from "../path.ts";
import { linesOf, prSelectionItem } from "./context.ts";
import { knownProject, useFileAt, useProjectRef, useRepoOf, type FileAt } from "./lines-data.ts";
import { prNumber, rangeOfLines, rangeText } from "./pr-link.ts";

const size = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;

/** `pulls.lines`' view: its params name the project, PR, file, side, commit and lines. */
export function LinesView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const number = prNumber(params.number ?? "");
  const path = params.path ?? "";
  const side = params.side === "base" ? "base" : "head";
  if (number === null || checkPath(path) !== null || !params.project) {
    return (
      <Failure title="Can't show these lines">
        This link doesn't name a file of a pull request.
      </Failure>
    );
  }
  return (
    <Lines
      key={JSON.stringify(params)}
      params={params}
      project={params.project}
      number={number}
      path={path}
      side={side}
      pane={pane}
    />
  );
}

function Failure({ title, children }: { title: string; children: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col p-4">
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{visible(children)}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

/** The warning look of an Alert: core's warning status tokens. */
const WARNING = "border-status-warning/40 bg-status-warning-soft text-status-warning";

function Lines(props: {
  params: Record<string, string>;
  project: string;
  number: number;
  path: string;
  side: "head" | "base";
  pane: PaneId;
}) {
  const { params, project, number, path, side, pane } = props;
  const range = rangeOfLines(params);
  const commit =
    params.commit && /^[0-9a-f]{7,40}$/i.test(params.commit) ? params.commit : undefined;
  const read = useFileAt({ project, number, path, side, commit: commit?.toLowerCase() });
  const repo = useRepoOf(project);
  const projectRef = useProjectRef(project, undefined);
  const [selection, setSelection] = useState<LineRange | null>(range ?? null);

  const file = read.state === "ready" ? read.value : null;
  const marks = useMemo(() => (file ? marksOf(file) : null), [file]);
  const shown = useMemo(() => (file && !file.binary ? linesOf(file) : []), [file]);
  const count = shown.at(-1)?.line ?? 0;
  // The lines chosen that the file has.
  const marked =
    selection && selection.from <= count
      ? { from: selection.from, to: Math.min(selection.to, count) }
      : null;
  // The heading names the lines chosen (the ones pick mode takes), else the ones cited.
  const headRange = marked ?? range;
  const view = { kind: "pulls.lines", params };
  const ref = file && {
    project,
    projectName: projectRef?.name,
    number,
    path,
    side,
    commit: file.commit,
  };
  // What pick mode takes for the heading: the lines chosen, as the view shows them.
  const picked = useMemo(
    () => (ref && marked && !file!.binary ? prSelectionItem(ref, shown, marked).option : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [file, marked?.from, marked?.to, project, projectRef?.name],
  );

  const link = (at: FileAt, range: LineRange, inProject: boolean) =>
    formatMention("pr", `${number}/${formatLineRange(path, range)}`, {
      commit: at.commit,
      ...(side === "base" ? { side: "base" } : {}),
      ...(inProject ? { project: projectRef?.name ?? project } : {}),
    });

  const filesTab = () => {
    if (!repo) return;
    openView(
      { kind: "pulls.pr", params: { repo, number: String(number), tab: "files", file: path } },
      "center",
    );
    focusPane("center");
  };
  // The head as of now: the commit the answer names, or none (the lines follow the latest commit).
  const latest = () => {
    const { commit: _old, ...rest } = params;
    openView(
      { kind: "pulls.lines", params: file ? { ...rest, commit: file.headOid } : rest },
      pane,
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        {/* In pick mode the heading stands for the lines chosen: they go into the message. */}
        <div
          className="-m-1 flex min-w-0 flex-1 flex-col rounded-md p-1"
          {...(picked ? pickable(picked) : {})}
        >
          <h2 className="font-mono text-sm break-words">
            {visible(path)
              .split("/")
              .map((part, i) => (
                <Fragment key={i}>
                  {i > 0 && (
                    <>
                      /<wbr />
                    </>
                  )}
                  {part}
                </Fragment>
              ))}
            {headRange && (
              <span className="whitespace-nowrap text-muted-foreground">
                :{rangeText(headRange)}
              </span>
            )}
          </h2>
          <p className="text-xs text-muted-foreground">
            <span title={file ? sourceWords(file) : undefined}>
              PR #{number} · {side === "head" ? "new (head)" : "old (base)"}
              {file ? ` · ${file.commit.slice(0, 7)}` : commit ? ` · ${commit.slice(0, 7)}` : ""}
              {file && !file.pinned ? " · follows the latest commit" : ""}
            </span>
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={!repo} onClick={filesTab}>
          <ExternalLinkIcon />
          Open in Files tab
        </Button>
      </header>
      {file?.outdated && (
        <Alert className={WARNING}>
          <TriangleAlertIcon />
          <AlertTitle>Outdated</AlertTitle>
          <AlertDescription className="text-status-warning">
            #{number} has new commits since {file.commit.slice(0, 7)} (now{" "}
            {file.headOid.slice(0, 7)}). Lines are shown as they were; the marks for changed lines
            are shown only at the latest commit.
          </AlertDescription>
          <div className="col-start-2 mt-1">
            <Button variant="outline" size="sm" onClick={() => latest()}>
              Show at the latest commit
            </Button>
          </div>
        </Alert>
      )}
      {file?.asked && (
        <Alert className={WARNING}>
          <TriangleAlertIcon />
          <AlertTitle>The old side may have moved</AlertTitle>
          <AlertDescription className="text-status-warning">
            The old side comes from #{number}'s latest changes (now {file.headOid.slice(0, 7)}), not{" "}
            {file.asked.slice(0, 7)}: line numbers may have moved.
          </AlertDescription>
        </Alert>
      )}
      {read.state === "loading" ? (
        <Skeleton className="h-40 w-full" aria-busy />
      ) : read.state === "error" ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>Can't show these lines</AlertTitle>
          <AlertDescription>{visible(read.message)}</AlertDescription>
          <div className="col-start-2 mt-1 flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={read.retry}>
              Try again
            </Button>
            {commit && (
              <Button variant="outline" size="sm" onClick={() => latest()}>
                Show at the latest commit
              </Button>
            )}
          </div>
        </Alert>
      ) : file!.binary ? (
        <Failure title="A binary file">
          {`${visible(path)} is binary (${size(file!.size)}): there are no lines to show.`}
        </Failure>
      ) : (
        <>
          <CodeExcerpt
            text={file!.text}
            sparse={file!.lines}
            language={languageOf(path) ?? ""}
            range={range}
            selection={marked}
            onSelect={setSelection}
            marks={marks!}
          />
          <CodeExcerptBar
            project={project}
            projectName={projectRef?.name}
            nameOf={(id) => knownProject(id)?.name}
            side={side === "base" ? "old" : undefined}
            only={
              side === "base"
                ? { lines: shown.map((l) => l.line), note: "Only the lines the patch holds" }
                : undefined
            }
            count={count}
            selection={marked}
            cited={
              range && marked ? { from: range.from, to: Math.min(range.to, count) } : undefined
            }
            onSelect={setSelection}
            item={(chosen) => prSelectionItem(ref!, shown, chosen)}
            link={(chosen, inProject) => link(file!, chosen, inProject)}
            view={view}
            pane={pane}
          />
          {file!.truncated && (
            <p className="text-xs text-muted-foreground">
              Only the start of the file is shown (256 KB of {size(file!.size)}).
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** What the meta line's tooltip says: where the lines came from, and what "latest" means. */
function sourceWords(file: FileAt): string {
  const from =
    file.source === "github"
      ? "Read from GitHub at this commit."
      : "From the pull request's latest patch: only the lines it holds.";
  return file.pinned
    ? from
    : `${from} No commit was named, so this is the PR's head as of now; it moves on with new pushes.`;
}

/** The marks to draw: the lines the PR adds (new side) or removes (old side). */
function marksOf(file: FileAt): Record<number, "added" | "removed"> {
  const marks: Record<number, "added" | "removed"> = {};
  for (const n of file.changed ?? []) marks[n] = file.side === "base" ? "removed" : "added";
  return marks;
}
