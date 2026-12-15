// A pane's back and forward buttons (T-60): they step that pane's own history;
// a right-click (or a long press on touch, or the context-menu key) lists the
// recent views to jump to. The browser's timeline follows
// (core/client/browser-history.ts).

import {
  ariaShortcut,
  isMac,
  layoutStore,
  paneBack,
  paneForward,
  useActivePane,
  usePaneSteps,
  type FeatureView,
  type HistoryEntry,
  type PaneId,
  type ViewRef,
} from "@dev-hub/core/client";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuTrigger,
} from "@dev-hub/core/ui";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { useShellUi } from "../features.ts";
import { IconButton } from "./Pane.tsx";
import { BACK_ALSO, BACK_SHORTCUT, FORWARD_ALSO, FORWARD_SHORTCUT } from "./shell-commands.ts";

/** Recent views a list offers, nearest first. */
const LIST_LIMIT = 15;

export function PaneHistoryButtons({ pane }: { pane: PaneId }) {
  const { back, forward } = usePaneSteps(pane);
  const keysHere = useActivePane() === pane;
  return (
    <>
      <StepButton
        pane={pane}
        label="Back in this pane"
        listLabel="Go back to"
        keys={keysHere ? [BACK_SHORTCUT, BACK_ALSO] : []}
        entries={back}
        onStep={() => paneBack(pane)}
      >
        <ArrowLeftIcon />
      </StepButton>
      <StepButton
        pane={pane}
        label="Forward in this pane"
        listLabel="Go forward to"
        keys={keysHere ? [FORWARD_SHORTCUT, FORWARD_ALSO] : []}
        entries={forward}
        onStep={() => paneForward(pane)}
      >
        <ArrowRightIcon />
      </StepButton>
    </>
  );
}

function StepButton({
  pane,
  label,
  listLabel,
  keys,
  entries,
  onStep,
  children,
}: {
  pane: PaneId;
  label: string;
  listLabel: string;
  /** The keys that do the same now: only on the focused pane. */
  keys: string[];
  entries: HistoryEntry[];
  onStep: () => void;
  children: ReactNode;
}) {
  const enabled = entries.length > 0;
  // ↓ or Shift+F10 opens the list from the keyboard (a Mac has no context-menu key):
  // a context-menu event at the button, which the menu opens at.
  const openList = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!enabled || !(event.key === "ArrowDown" || (event.key === "F10" && event.shiftKey))) return;
    event.preventDefault();
    const button = event.currentTarget;
    const box = button.getBoundingClientRect();
    // After this key's own handling, so the menu's focus-outside check doesn't close it.
    setTimeout(() =>
      button.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: box.left, clientY: box.bottom }),
      ),
    );
  };
  // At an end it stays focusable (aria-disabled, not disabled), so a keyboard user
  // stepping to the end keeps their place on it.
  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild disabled={!enabled}>
        <span className="inline-flex">
          <IconButton
            label={label}
            shortcut={keys[0]}
            aria-keyshortcuts={keys.map((k) => ariaShortcut(k, isMac)).join(" ") || undefined}
            hint={enabled ? "Right-click or ↓ for recent views" : undefined}
            aria-disabled={!enabled || undefined}
            className="aria-disabled:opacity-50"
            onClick={() => enabled && onStep()}
            onKeyDown={openList}
          >
            {children}
          </IconButton>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent className="max-w-80">
        <ContextMenuLabel>{listLabel}</ContextMenuLabel>
        {entries.slice(0, LIST_LIMIT).map((entry) => (
          <ContextMenuItem key={entry.index} onSelect={() => layoutStore.go(pane, entry.index)}>
            <EntryTitle view={entry.view} />
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** A recent view's name as its pane header shows it: the view's live title when it has one. */
function EntryTitle({ view }: { view: ViewRef }) {
  const feature = useShellUi().views.get(view.kind);
  if (!feature) return <span className="truncate">{view.kind}</span>;
  // Keyed by kind: a view's `useTitle` hook must not change between renders.
  return <LiveTitle key={view.kind} feature={feature} params={view.params} />;
}

function LiveTitle({ feature, params }: { feature: FeatureView; params: Record<string, string> }) {
  const useTitle = feature.useTitle ?? feature.title;
  return <span className="truncate">{useTitle(params) || feature.kind}</span>;
}
