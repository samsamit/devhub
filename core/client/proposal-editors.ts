// Where a setting proposal's Edit opens (`FeatureUi.proposalEditors`,
// docs/specs/setting-proposals.md 4): the feature that owns a proposable verb
// opens its own editor for that setting, prefilled with the proposed input,
// and saving there is the person's own change. The shell publishes the
// running features' editors on every registration; the proposal card reads
// them with `useProposalEditor`. Core never names a feature.

import { useSyncExternalStore } from "react";

/** Opens the setting's own editor, prefilled with a proposed call's input. */
export type ProposalEditor = {
  /** The proposable verb, e.g. "workspaces.setSetting". */
  verb: string;
  /** Opens the editor with these values in it (the call's exact input). */
  open: (input: Record<string, unknown>) => void;
};

type Editors = ReadonlyMap<string, ProposalEditor["open"]>;

let byVerb: Editors = new Map();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** For the shell: the running features' editors, by verb (`ShellUi.proposalEditors`). */
export function setProposalEditors(next: Editors): void {
  if (next.size === byVerb.size && [...next].every(([verb, open]) => byVerb.get(verb) === open))
    return;
  byVerb = next;
  for (const listener of listeners) listener();
}

/** The editor that opens for this verb's proposed calls, or undefined when none is registered. */
export function useProposalEditor(verb: string): ProposalEditor["open"] | undefined {
  return useSyncExternalStore(subscribe, () => byVerb.get(verb));
}

/** Every registered editor, by verb: for a card that asks which of its calls have one. */
export function useProposalEditors(): Editors {
  return useSyncExternalStore(subscribe, () => byVerb);
}
