// The `pr` mention (code-references.md 1, 4): `devhub:pr/123` is a PR's page, and
// `devhub:pr/123/src/a.ts:L10-L24?commit=<sha>&side=head|base&project=<name>` lines of one
// file in it, at a commit. A PR's number in plain text (`PR #123`, a bare `#123`) is found too
// (code-references.md 1.1) and shows as the chip only where `plainPrRepo` gives it a repo; else
// it stays the text it was. Every string that came from GitHub (a title, a file's name) goes
// through visible().

import {
  useItem,
  visible,
  type MentionKind,
  type MentionProps,
  type ViewRef,
} from "@dev-hub/core/client";
import { MentionChip } from "@dev-hub/core/ui";
import { FileCodeIcon, GitPullRequestIcon } from "lucide-react";
import { isValidElement, useCallback, useSyncExternalStore, type ReactNode } from "react";
import { prKey, prStore, usePullsLoad } from "./data.ts";
import { useProjectRef, useRepoOf } from "./lines-data.ts";
import {
  findPrs,
  isBareNumber,
  linesParams,
  parsePrTarget,
  plainPrRepo,
  prLabel,
  rangeText,
  type PrRef,
} from "./pr-link.ts";

const STATE_WORDS = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" } as const;

/** The chip's label: the link's own text, or `#123 a.ts:10–24`; all of it visible(). */
const labelOf = (label: MentionProps["label"], ref: PrRef) =>
  typeof label === "string" && label ? visible(label) : visible(prLabel(ref));

/** The text a chip's label shows: a recognised number's own text, or its inline code's. */
const textOf = (node: ReactNode): string => {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
};

/** `plainPrRepo` over the PRs pulls knows, kept live; null while `on` is false. */
function usePlainRepo(on: boolean, number: number, bare: boolean, repo: string | null | undefined) {
  const read = useCallback(
    () => (on ? plainPrRepo(prStore.getState().items.values(), number, bare, repo) : null),
    [on, number, bare, repo],
  );
  return useSyncExternalStore(on ? prStore.subscribe : noSubscribe, read, read);
}

const noSubscribe = () => () => {};

function PrChip({ target, params, label, exact, scope }: MentionProps) {
  const ref = parsePrTarget(target, params);
  usePullsLoad();
  const project = useProjectRef(params.project, scope.project);
  const projectRepo = useRepoOf(project?.id ?? "");
  // A number found in plain text: in the chat's project's repo (none while it loads), or with no
  // project the one repo pulls knows it in.
  const plain = !exact && !!ref && !ref.path;
  const found = usePlainRepo(
    plain,
    ref?.number ?? 0,
    isBareNumber(textOf(label)),
    scope.project ? (project ? projectRepo : null) : undefined,
  );
  const repo = plain ? found : projectRepo;
  const pr = useItem(prStore, repo && ref ? prKey(repo, ref.number) : "");
  // Not a link the verb would take, or a number that names no PR here: the text it was.
  if (!ref || (plain && !repo)) return <>{label ?? target}</>;
  const title = pr ? visible(pr.title) : null;
  // A number found in inline code keeps its code element: its words and its code look.
  const line = plain && isValidElement(label) ? label : labelOf(label, ref);
  const missing = !plain && (project === null || (project !== undefined && !repo));
  let view: ViewRef | undefined;
  if (plain && repo) view = { kind: "pulls.pr", params: { repo, number: String(ref.number) } };
  else if (project && repo) {
    view = ref.path
      ? { kind: "pulls.lines", params: linesParams(project.id, { ...ref, path: ref.path }) }
      : { kind: "pulls.pr", params: { repo, number: String(ref.number) } };
  }
  const facts = [
    ...(pr ? [{ label: "State", value: STATE_WORDS[pr.state] }] : []),
    ...(ref.path ? [{ label: "File", value: visible(ref.path) }] : []),
    ...(ref.range
      ? [{ label: ref.range.from === ref.range.to ? "Line" : "Lines", value: rangeText(ref.range) }]
      : []),
    ...(ref.path
      ? [{ label: "Side", value: ref.side === "head" ? "New (head)" : "Old (base)" }]
      : []),
    ...(ref.commit ? [{ label: "Commit", value: ref.commit.slice(0, 7) }] : []),
  ];
  return (
    <MentionChip
      icon={ref.path ? FileCodeIcon : GitPullRequestIcon}
      // `devhub:pr/123` alone shows its title; with a file the label names the lines.
      label={!ref.path && title && label == null ? `#${ref.number} ${title}` : line}
      title={<span className="break-words">{title ?? `Pull request #${ref.number}`}</span>}
      detail={
        plain
          ? (repo ?? undefined)
          : project === null
            ? params.project
              ? `No project named ${visible(params.project)}.`
              : "No project to look in."
            : project && !repo
              ? `${visible(project.name)} has no GitHub repository.`
              : (repo ?? undefined)
      }
      facts={facts}
      view={view}
      openLabel={
        ref.path ? `Show lines of ${visible(ref.path)} in #${ref.number}` : `Open #${ref.number}`
      }
      missing={missing}
    />
  );
}

export const pullsMentions: MentionKind[] = [{ kind: "pr", find: findPrs, Chip: PrChip }];
