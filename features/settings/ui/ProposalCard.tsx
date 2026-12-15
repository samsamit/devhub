// The setting proposal card in a chat (FeatureUi.toolViews), under a call of
// settings.propose or settings.reviseProposal: the proposal as it is now (its
// latest revision, which is what Approve takes), with the live status.

import type { ToolViewProps } from "@dev-hub/core/client";
import type { Proposal } from "../contract.ts";
import { useProposal, useProposalsLoad } from "./data.ts";
import { ProposalBody } from "./ProposalBody.tsx";

/** The proposal a call answered with, or null while it runs or when it failed. */
export function proposalOf(props: ToolViewProps): Proposal | null {
  if (props.status !== "done" || !props.result) return null;
  try {
    const out = JSON.parse(props.result) as { proposal?: Proposal };
    return out.proposal?.id ? out.proposal : null;
  } catch {
    return null;
  }
}

export function ProposalCard(props: ToolViewProps) {
  const answered = proposalOf(props);
  if (!answered) return null;
  return <Card answered={answered} />;
}

function Card({ answered }: { answered: Proposal }) {
  useProposalsLoad();
  // Only the store's copy can be approved or declined: the call's own copy
  // may be stale, so until the store has the proposal it shows read-only.
  const inStore = useProposal(answered.id);
  const live = inStore ?? answered;
  return (
    <div className="mt-1 ml-6 flex max-w-xl flex-col rounded-md border border-border p-3">
      {inStore && live.revision > answered.revision && (
        <p className="mb-2 text-xs text-muted-foreground">
          Revised since this call: the card shows revision {live.revision}.
        </p>
      )}
      <ProposalBody proposal={live} decided={!inStore} />
    </div>
  );
}
