// The `pr` mention (code-references.md 1, 4): `devhub:pr/123` is a PR's page, and
// `devhub:pr/123/src/a.ts:L10-L24?commit=<sha>&side=head|base&project=<name>` lines of one
// file in it, at a commit. A link only, never found in plain text. Every string that came
// from GitHub (a title, a file's name) goes through visible().

import {
  useItem,
  visible,
  type MentionKind,
  type MentionProps,
  type ViewRef,
} from "@dev-hub/core/client";
import { MentionChip } from "@dev-hub/core/ui";
import { FileCodeIcon, GitPullRequestIcon } from "lucide-react";
import { prKey, prStore, usePullsLoad } from "./data.ts";
import { useProjectRef, useRepoOf } from "./lines-data.ts";
import { linesParams, parsePrTarget, prLabel, rangeText, type PrRef } from "./pr-link.ts";

const STATE_WORDS = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" } as const;

/** The chip's label: the link's own text, or `#123 a.ts:10–24`; all of it visible(). */
const labelOf = (label: MentionProps["label"], ref: PrRef) =>
  typeof label === "string" && label ? visible(label) : visible(prLabel(ref));

function PrChip({ target, params, label, scope }: MentionProps) {
  const ref = parsePrTarget(target, params);
  usePullsLoad();
  const project = useProjectRef(params.project, scope.project);
  const repo = useRepoOf(project?.id ?? "");
  const pr = useItem(prStore, repo && ref ? prKey(repo, ref.number) : "");
  // Not a link the verb would take: the text it was.
  if (!ref) return <>{label ?? target}</>;
  const title = pr ? visible(pr.title) : null;
  const line = labelOf(label, ref);
  const missing = project === null || (project !== undefined && !repo);
  let view: ViewRef | undefined;
  if (project && repo) {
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
        project === null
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

export const pullsMentions: MentionKind[] = [{ kind: "pr", Chip: PrChip }];
