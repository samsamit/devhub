// Triggers' part of Needs you (core's needs-you.ts): one card per trigger that
// has told the person something not yet dismissed (Tell me, a loop, a pause, a
// changed approval). The notices of one trigger fold into one card with the
// newest first, Open trigger and Dismiss.

import {
  errorText,
  openSettings,
  type NeedsYouCardProps,
  type NeedsYouEntry,
  type NeedsYouKind,
} from "@dev-hub/core/client";
import { Button, Spinner } from "@dev-hub/core/ui";
import { useRef, useState } from "react";
import { agoLabel, cardsOf } from "./apply.ts";
import {
  dismissCard,
  noticesStore,
  startLoading,
  useNoticesOf,
  useNow,
  useProjectName,
  useTrigger,
  useTriggersLoad,
} from "./data.ts";
import { TRIGGERS_SETTINGS } from "./parts.tsx";

/** Notices shown on a card; the rest are counted. */
const SHOWN = 3;

export function TriggerCard({ id, gone, onAnswering, onFailed }: NeedsYouCardProps) {
  useTriggersLoad();
  const trigger = useTrigger(id);
  const project = useProjectName(trigger?.projectId ?? "");
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const notices = useNoticesOf(id);
  // A card that is leaving keeps what it showed.
  const kept = useRef(notices);
  if (notices.length > 0) kept.current = notices;
  const shown = notices.length > 0 ? notices : kept.current;
  const name = shown[0]?.triggerName ?? trigger?.name ?? "A trigger";
  const dismiss = async () => {
    setBusy(true);
    onAnswering("right");
    try {
      await dismissCard(id, trigger?.projectId ?? null);
    } catch (e) {
      setBusy(false);
      onFailed(errorText(e));
    }
  };
  if (shown.length === 0) return null;
  const where = trigger?.projectId === null ? "All projects" : project;
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm" data-trigger={id}>
      <p className="truncate font-medium" title={name}>
        Trigger: {name}
        {where && <span className="font-normal text-muted-foreground"> · {where}</span>}
      </p>
      <ul className="flex flex-col gap-1">
        {shown.slice(0, SHOWN).map((n) => (
          <li key={n.id} className="flex gap-2">
            <span className="min-w-0 flex-1">{n.text}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{agoLabel(n.at, now)}</span>
          </li>
        ))}
      </ul>
      {shown.length > SHOWN && (
        <p className="text-xs text-muted-foreground">and {shown.length - SHOWN} more</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!trigger}
          onClick={() => openSettings(TRIGGERS_SETTINGS, id)}
        >
          Open trigger
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || gone !== null}
          onClick={() => void dismiss()}
        >
          {busy && <Spinner />}
          Dismiss
        </Button>
      </div>
    </div>
  );
}

let lastRead: { state: unknown; items: readonly NeedsYouEntry[] } = { state: null, items: [] };

export const triggersKind: NeedsYouKind = {
  kind: "trigger",
  Card: TriggerCard,
  read: () => {
    const state = noticesStore.getState();
    if (state !== lastRead.state) lastRead = { state, items: cardsOf(state, lastRead.items) };
    return lastRead.items;
  },
  // Listening keeps the notices loaded and live, whatever else is on screen.
  subscribe: (listener) => {
    const stop = startLoading();
    const off = noticesStore.subscribe(listener);
    return () => {
      off();
      stop();
    };
  },
};
