// One pane (center or right): a header the shell draws for every view (title,
// move, close) and the view itself, found by kind.

import {
  AGENT_MAKEUP_VIEW,
  focusPane,
  useActivePane,
  useLayout,
  usePaneSteps,
  ariaShortcut,
  isMac,
  moveView,
  PaneProvider,
  type FeatureView,
  type PaneId,
  type ViewRef,
} from "@dev-hub/core/client";
import {
  Button,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Shortcut,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@dev-hub/core/ui";
import {
  CircleSlashIcon,
  ArrowLeftToLineIcon,
  ArrowRightToLineIcon,
  PanelLeftCloseIcon,
  XIcon,
} from "lucide-react";
import { useId, useRef, type ComponentProps, type ReactNode } from "react";
import { useShellUi } from "../features.ts";
import { AgentMakeupView } from "./AgentMakeup.tsx";
import { PaneHistoryButtons } from "./PaneHistory.tsx";
import { useScrollMemory } from "./scroll-memory.ts";
import { closePane, CLOSE_PANE_SHORTCUT, MOVE_VIEW_SHORTCUT } from "./shell-commands.ts";
import { useNarrow } from "./use-narrow.ts";

/**
 * The narrowest a pane's content gets beside the other panes, in px: the
 * phone width every view is built and checked at (the 420 shots), so a pane
 * never shows a view narrower than it was designed for. The shell's panels
 * can't be dragged below it; where the window is too small for the sidebar
 * and both panes at this width, the content scrolls sideways instead of
 * squeezing. On a phone the pane is the screen, so no minimum applies.
 */
export const PANE_MIN_WIDTH = 420;

/**
 * The shell's own views, shown whichever features run: a feature opens one
 * through core's client (`openAgentMakeup`) instead of building its own. A
 * feature's view of the same kind would win; none should take a `hub.` kind.
 */
const SHELL_VIEWS: ReadonlyMap<string, FeatureView> = new Map([
  [
    AGENT_MAKEUP_VIEW,
    {
      kind: AGENT_MAKEUP_VIEW,
      title: (params) => `Agent: ${params.agent ?? ""}`,
      View: AgentMakeupView,
    },
  ],
]);

export function IconButton({
  label,
  shortcut,
  hint,
  children,
  ...props
}: {
  label: string;
  shortcut?: string;
  /** A second line in the tooltip only, e.g. how to reach more. */
  hint?: string;
  children: ReactNode;
} & ComponentProps<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-keyshortcuts={shortcut ? ariaKeys(shortcut) : undefined}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="flex flex-col items-start gap-0.5">
        <span className="flex items-center gap-2">
          {label}
          {shortcut ? <Shortcut keys={shortcut} /> : null}
        </span>
        {hint ? <span className="opacity-70">{hint}</span> : null}
      </TooltipContent>
    </Tooltip>
  );
}

/** A one-chord shortcut for `aria-keyshortcuts`; a sequence ("p x") gets none (keys.ts). */
const ariaKeys = (shortcut: string) => ariaShortcut(shortcut, isMac);

export function Pane({
  pane,
  view: ref,
  leading,
  trailing,
}: {
  pane: PaneId;
  view: ViewRef | null;
  /** Shell controls before the pane's back and forward, e.g. the sidebar toggle. */
  leading?: ReactNode;
  /** Shell controls after the view's own, e.g. "show side view". */
  trailing?: ReactNode;
}) {
  const views = useShellUi().views;
  const view = ref ? (views.get(ref.kind) ?? SHELL_VIEWS.get(ref.kind)) : undefined;
  const titleId = useId();
  const to: PaneId = pane === "center" ? "right" : "center";
  const narrow = useNarrow();
  const mark = usePaneMark(pane, narrow);
  const box = useRef<HTMLDivElement>(null);
  useScrollMemory(pane, ref ? viewKey(ref) : null, box);

  return (
    <section
      data-pane={pane}
      {...(ref ? { "aria-labelledby": titleId } : { "aria-label": `${pane} pane` })}
      className="flex h-full min-h-0 min-w-0 flex-col bg-background"
    >
      <header
        data-focused-pane={mark === "focused" || undefined}
        className={cn(
          "relative flex h-11 shrink-0 items-center gap-1 border-b px-2",
          mark === "focused" &&
            "after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-muted-foreground",
          mark === "other" && "[&_h2]:text-muted-foreground",
        )}
      >
        {leading}
        <PaneHistoryButtons pane={pane} />
        {view && ref ? (
          // Keyed by kind: a view's `useTitle` hook must not change between renders.
          <ViewTitle key={ref.kind} id={titleId} view={view} params={ref.params} />
        ) : (
          <Title id={titleId} text={ref ? "Not available" : ""} />
        )}
        {ref && (
          <>
            <IconButton
              label={to === "right" ? "Move to right pane" : "Move to center"}
              shortcut={MOVE_VIEW_SHORTCUT}
              onClick={() => {
                moveView(pane, to);
                focusPane(to);
              }}
            >
              {to === "right" ? <ArrowRightToLineIcon /> : <ArrowLeftToLineIcon />}
            </IconButton>
            <IconButton
              label="Close"
              shortcut={CLOSE_PANE_SHORTCUT}
              onClick={() => closePane(pane)}
            >
              <XIcon />
            </IconButton>
          </>
        )}
        {trailing}
      </header>
      {/* Focusable by script only: the target of "focus pane" when the view has no main field.
          It scrolls sideways only (a view kept PANE_MIN_WIDTH wide), never down (T-36). */}
      <div
        data-pane-content
        tabIndex={-1}
        className="relative min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden outline-none"
      >
        {/* The view's box: the pane's height exactly, a containing block, and clipped
            below, so nothing in the view (an absolute sr-only label, a child taller than
            the pane) can make the frame scroll as well. The view brings its one scroller. */}
        <div
          ref={box}
          data-pane-view
          className="relative h-full overflow-y-clip"
          style={narrow ? undefined : { minWidth: PANE_MIN_WIDTH }}
        >
          {!ref ? (
            <EmptyPane />
          ) : view ? (
            // Keyed by kind and params: another session gets a fresh view, not this one's state
            // (unless the view says which params matter: FeatureView.key).
            <PaneProvider pane={pane}>
              <view.View
                key={view.key ? JSON.stringify([ref.kind, view.key(ref.params)]) : viewKey(ref)}
                params={ref.params}
                pane={pane}
              />
            </PaneProvider>
          ) : (
            <Unavailable kind={ref.kind} pane={pane} />
          )}
        </div>
      </div>
    </section>
  );
}

/** Whether back and forward act on this pane; null while there is no other on screen to tell it from. */
function usePaneMark(pane: PaneId, narrow: boolean): "focused" | "other" | null {
  const active = useActivePane();
  const { right } = useLayout();
  if (narrow || !right) return null;
  return active === pane ? "focused" : "other";
}

/** One key per distinct view: its kind and its params, in a stable order. */
export const viewKey = (ref: ViewRef) =>
  JSON.stringify([ref.kind, Object.entries(ref.params).sort(([a], [b]) => a.localeCompare(b))]);

function ViewTitle({
  id,
  view,
  params,
}: {
  id: string;
  view: FeatureView;
  params: Record<string, string>;
}) {
  const useTitle = view.useTitle ?? view.title;
  return <Title id={id} text={useTitle(params)} />;
}

function Title({ id, text }: { id: string; text: string }) {
  return (
    <h2 id={id} className="min-w-0 flex-1 truncate px-1 text-sm font-medium" title={text}>
      {text}
    </h2>
  );
}

function EmptyPane() {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PanelLeftCloseIcon />
        </EmptyMedia>
        <EmptyTitle>Nothing open</EmptyTitle>
        <EmptyDescription>Pick something from the sidebar to open it here.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function Unavailable({ kind, pane }: { kind: string; pane: PaneId }) {
  const back = usePaneSteps(pane).back.length > 0;
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CircleSlashIcon />
        </EmptyMedia>
        <EmptyTitle>This view isn't available</EmptyTitle>
        <EmptyDescription>
          No enabled feature shows <span className="font-mono">{kind}</span>. It may be turned off
          in Settings. {back ? "Go back, or close it" : "Close it"} to free the pane.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
