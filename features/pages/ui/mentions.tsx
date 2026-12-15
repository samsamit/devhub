// The page mention (docs/specs/mentions.md 3): `devhub:page/<id>` in a chat is
// a chip with the page's live title; its card shows the revision and the
// ticket it is linked to, and a click opens the page in the right pane, where
// it follows the page's changes. Pages have no key to find in plain text.

import { useItem, type MentionKind, type MentionProps } from "@dev-hub/core/client";
import { MentionChip } from "@dev-hub/core/ui";
import { FileTextIcon } from "lucide-react";
import { pagesStore, usePagesLoad, useProjectName } from "./data.ts";
import { pageView } from "./rows.tsx";

function PageChip({ target, label }: MentionProps) {
  const load = usePagesLoad();
  const title = useItem(pagesStore, target, (p) => p?.title);
  const revision = useItem(pagesStore, target, (p) => p?.revision);
  const ticket = useItem(pagesStore, target, (p) => p?.ticket?.key);
  const projectId = useItem(pagesStore, target, (p) => p?.projectId ?? "");
  const project = useProjectName(projectId);
  if (title === undefined) {
    return (
      <MentionChip
        icon={FileTextIcon}
        label={label ?? "Page"}
        title={label ?? "Page"}
        detail={load.state === "loading" ? "Looking…" : "This page is gone."}
        missing={load.state !== "loading"}
      />
    );
  }
  return (
    <MentionChip
      icon={FileTextIcon}
      label={label ?? title}
      title={title}
      detail={project}
      facts={[
        { label: "Revision", value: String(revision) },
        ...(ticket ? [{ label: "Ticket", value: ticket }] : []),
      ]}
      view={pageView(projectId, target)}
      openLabel={`Open page ${title}`}
    />
  );
}

export const pagesMentions: MentionKind[] = [{ kind: "page", Chip: PageChip }];
