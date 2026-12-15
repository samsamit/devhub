// Project settings → Proposals: the setting proposals made for this project,
// those waiting for the person first (each the full card), then the history.

import { type ProjectSettingsPartProps } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
} from "@dev-hub/core/ui";
import { SlidersHorizontalIcon } from "lucide-react";
import { retryProposals, useProjectProposals, useProposalsLoad } from "./data.ts";
import { ProposalBody } from "./ProposalBody.tsx";

export function ProjectProposals({ project }: ProjectSettingsPartProps) {
  const load = useProposalsLoad();
  const proposals = useProjectProposals(project);
  if (load.state === "loading") {
    return (
      <div
        className="flex flex-col gap-3"
        role="status"
        aria-busy="true"
        aria-label="Loading the setting proposals"
      >
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the setting proposals</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={retryProposals}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (proposals.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SlidersHorizontalIcon />
          </EmptyMedia>
          <EmptyTitle>No setting proposals</EmptyTitle>
          <EmptyDescription>
            When an agent wants a setting only you may change, its proposal shows here, in its chat
            and in Needs you, for you to approve or decline.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const waiting = proposals.filter((p) => p.status === "waiting");
  const decided = proposals.filter((p) => p.status !== "waiting");
  return (
    <div className="flex flex-col gap-6">
      {waiting.length > 0 && (
        <section className="flex flex-col gap-3" aria-label="Waiting">
          <h3 className="text-sm font-medium">Waiting</h3>
          {waiting.map((p) => (
            <div key={p.id} className="rounded-md border border-border p-3">
              <ProposalBody proposal={p} showProject={false} />
            </div>
          ))}
        </section>
      )}
      {decided.length > 0 && (
        <section className="flex flex-col gap-3" aria-label="History">
          <h3 className="text-sm font-medium">History</h3>
          {decided.map((p) => (
            <div key={p.id} className="rounded-md border border-border p-3">
              <ProposalBody proposal={p} showProject={false} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
