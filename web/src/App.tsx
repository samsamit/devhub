// The app shell (D15): a resizable left panel (a top area of feature rows and
// the New button, then feature sidebar sections), a center pane and a right
// pane, each showing one view. Below `md` the left panel becomes a sheet and
// the right pane covers the center.

import {
  closeView,
  installShell,
  layoutStore,
  setActivePane,
  setCoveredPane,
  useLayout,
  usePanelSizes,
  usePaneSteps,
  useViewRequests,
} from "@dev-hub/core/client";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  TooltipProvider,
  cn,
  usePanelRef,
} from "@dev-hub/core/ui";
import { MenuIcon, PanelLeftIcon, PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { useEffect, useState, type MouseEvent } from "react";
import { CommandLayer } from "./shell/CommandLayer.tsx";
import { afterPaint, focusInPane, focusInSidebar } from "./shell/focus.ts";
import { Logo } from "./shell/Logo.tsx";
import { IconButton, Pane, PANE_MIN_WIDTH } from "./shell/Pane.tsx";
import {
  REOPEN_RIGHT_SHORTCUT,
  reopenRight,
  TOGGLE_SIDEBAR_SHORTCUT,
} from "./shell/shell-commands.ts";
import { SettingsButton, SettingsDialog } from "./shell/Settings.tsx";
import { Sidebar, SidebarFooter } from "./shell/Sidebar.tsx";
import { AgentAppearanceNotice } from "./shell/appearance/AgentNotice.tsx";
import { useNarrow } from "./shell/use-narrow.ts";

export function App() {
  const narrow = useNarrow();
  // Views that Claude, the CLI or an MCP client open (hub.openView).
  useViewRequests();
  return (
    <TooltipProvider>
      {narrow ? <NarrowShell /> : <WideShell />}
      <CommandLayer />
      <SettingsDialog />
      <AgentAppearanceNotice />
    </TooltipProvider>
  );
}

/**
 * The shell's outer box (T-11): exactly the viewport, positioned and clipped,
 * so nothing a view holds can make the page scroll. Absolutely placed pieces
 * (an `sr-only` label, a virtual list's rows) whose scroller isn't positioned
 * are placed against this box and clipped here instead of growing the page.
 */
const SHELL_ROOT = "relative h-dvh w-dvw overflow-clip";

/** A scroller in the shell: positioned, so absolutely placed content scrolls and clips with it. */
const SHELL_SCROLLER = "relative min-h-0 min-w-0 flex-1";

function Brand() {
  return <Logo className="px-4" />;
}

// The library marks a handle under the pointer or being dragged.
const HANDLE = "data-[separator=active]:bg-ring data-[separator=hover]:bg-ring";

function WideShell() {
  const views = useLayout();
  const sizes = usePanelSizes();
  const leftRef = usePanelRef();
  const rightRef = usePanelRef();
  const hasRight = views.right !== null;

  // The layout at mount; later sizes come from the panels themselves.
  const [initial] = useState(() => {
    const left = sizes.leftCollapsed ? 0 : sizes.left;
    const right = hasRight ? sizes.right : 0;
    return { left, center: 100 - left - right, right };
  });

  // Opening a view on the right shows the panel; emptying it hides it.
  useEffect(() => {
    const panel = rightRef.current;
    if (!panel) return;
    if (hasRight && panel.isCollapsed()) panel.resize(`${layoutStore.getState().sizes.right}%`);
    if (!hasRight && !panel.isCollapsed()) panel.collapse();
  }, [hasRight, rightRef]);

  // A file dropped where nothing takes it does nothing: the browser would open it in place of
  // dev-hub (Firefox shows a dropped text file or PDF in the tab). A drop target handles it first.
  useEffect(() => {
    const guard = (event: DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      if (event.type === "dragover") event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);

  const toggleLeft = () => {
    const panel = leftRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.resize(`${layoutStore.getState().sizes.left}%`);
    else panel.collapse();
  };

  // The keyboard commands' way into the layout.
  useEffect(() => {
    const reveal = () => {
      const panel = leftRef.current;
      if (panel?.isCollapsed()) panel.resize(`${layoutStore.getState().sizes.left}%`);
    };
    return installShell({
      revealSidebar: reveal,
      toggleSidebar: () => {
        const panel = leftRef.current;
        if (!panel) return;
        if (panel.isCollapsed()) panel.resize(`${layoutStore.getState().sizes.left}%`);
        else panel.collapse();
      },
      focus: (target, options) => {
        if (target === "sidebar") reveal();
        afterPaint(() => (target === "sidebar" ? focusInSidebar() : focusInPane(target, options)));
      },
    });
  }, [leftRef]);

  // The group sets its own height inline (100%), so the wrapper sizes it.
  return (
    <div data-shell-root className={SHELL_ROOT}>
      <ResizablePanelGroup
        id="shell"
        defaultLayout={initial}
        onLayoutChanged={(layout, meta) => {
          const l = { ...layout, ...meta.requestedLayout };
          layoutStore.applyPanelLayout({ left: l.left, right: l.right });
          // Dragging the right panel shut closes its view.
          if (meta.isUserInteraction && (l.right ?? 0) < 1) closeView("right");
        }}
      >
        <ResizablePanel
          id="left"
          panelRef={leftRef}
          collapsible
          collapsedSize={0}
          minSize={200}
          maxSize="40%"
          className="bg-sidebar text-sidebar-foreground"
        >
          <div className="flex h-full min-h-0 min-w-0 flex-col">
            <div className="flex h-11 shrink-0 items-center justify-between border-b pr-2">
              <Brand />
              <SettingsButton />
            </div>
            <div className={cn(SHELL_SCROLLER, "flex flex-col overflow-y-auto")}>
              <Sidebar />
            </div>
          </div>
        </ResizablePanel>
        <ResizableHandle aria-label="Resize sidebar" className={HANDLE} />
        <ResizablePanel id="center" minSize={PANE_MIN_WIDTH}>
          <Pane
            pane="center"
            view={views.center}
            leading={
              <IconButton
                label={sizes.leftCollapsed ? "Show sidebar" : "Hide sidebar"}
                shortcut={TOGGLE_SIDEBAR_SHORTCUT}
                aria-expanded={!sizes.leftCollapsed}
                onClick={toggleLeft}
              >
                <PanelLeftIcon />
              </IconButton>
            }
            trailing={<ReopenRight />}
          />
        </ResizablePanel>
        {/* Invisible, not `hidden`, while the right pane is empty: a separator
            with display:none breaks the group's hit test, so the sidebar's
            handle could no longer be dragged. */}
        <ResizableHandle
          aria-label="Resize right pane"
          disabled={!hasRight}
          className={cn(HANDLE, !hasRight && "invisible")}
        />
        <ResizablePanel
          id="right"
          panelRef={rightRef}
          collapsible
          collapsedSize={0}
          minSize={PANE_MIN_WIDTH}
        >
          {hasRight && <Pane pane="right" view={views.right} />}
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  );
}

/** The way back to a right pane that was closed, while it has something to show. */
function ReopenRight() {
  const { right } = useLayout();
  const { back } = usePaneSteps("right");
  if (right || back.length === 0) return null;
  return (
    <IconButton label="Reopen right pane" shortcut={REOPEN_RIGHT_SHORTCUT} onClick={reopenRight}>
      <PanelRightOpenIcon />
    </IconButton>
  );
}

function NarrowShell() {
  const views = useLayout();
  const [menuOpen, setMenuOpen] = useState(false);
  // The right view covers the center; "hide right pane" uncovers it until another view opens there.
  const [hiddenRight, setHiddenRight] = useState<typeof views.right>(null);
  const showRight = views.right !== null && views.right !== hiddenRight;

  // The chat under the right pane isn't on screen: a view that added to it says so.
  useEffect(() => {
    setCoveredPane(showRight ? "center" : null, () => setHiddenRight(views.right));
    return () => setCoveredPane(null);
  }, [showRight, views.right]);

  // The one pane on screen is the focused one, and the only one Back steps.
  useEffect(() => {
    setActivePane(showRight ? "right" : "center");
    layoutStore.setCovered(showRight ? "center" : views.right ? "right" : null, () =>
      setHiddenRight(layoutStore.getState().views.right),
    );
  }, [showRight, views]);
  useEffect(() => () => layoutStore.setCovered(null), []);

  // Opening something from the sheet closes it, as does any other layout change.
  useEffect(() => setMenuOpen(false), [views]);

  // The keyboard commands' way into the layout: the sidebar is the sheet here.
  useEffect(
    () =>
      installShell({
        revealSidebar: () => setMenuOpen(true),
        toggleSidebar: () => setMenuOpen((open) => !open),
        focus: (target, options) => {
          if (target === "sidebar") setMenuOpen(true);
          else if (target === "right") setHiddenRight(null);
          else setHiddenRight(layoutStore.getState().views.right);
          afterPaint(() =>
            target === "sidebar" ? focusInSidebar() : focusInPane(target, options),
          );
        },
      }),
    [],
  );
  // A toggle (aria-expanded, e.g. a tree's expand button) keeps it open.
  const closeOnAction = (event: MouseEvent) => {
    const control = (event.target as Element).closest("button, a");
    if (control && !control.hasAttribute("aria-expanded")) setMenuOpen(false);
  };

  return (
    <div data-shell-root className={SHELL_ROOT}>
      {/* Under the right pane nothing of it may be reached. */}
      <div className="isolate h-full" inert={showRight}>
        <Pane
          pane="center"
          view={views.center}
          leading={
            <IconButton label="Open sidebar" onClick={() => setMenuOpen(true)}>
              <MenuIcon />
            </IconButton>
          }
          trailing={
            views.right && !showRight ? (
              <IconButton label="Show right pane" onClick={() => setHiddenRight(null)}>
                <PanelRightOpenIcon />
              </IconButton>
            ) : (
              <ReopenRight />
            )
          }
        />
      </div>
      {showRight && (
        <div className="absolute inset-0 z-10">
          <Pane
            pane="right"
            view={views.right}
            leading={
              <IconButton label="Hide right pane" onClick={() => setHiddenRight(views.right)}>
                <PanelRightCloseIcon />
              </IconButton>
            }
          />
        </div>
      )}
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent
          side="left"
          className="gap-0 bg-sidebar p-0 text-sidebar-foreground"
          // Not the first control, the search field: that would raise a phone's keyboard.
          onOpenAutoFocus={(event) => {
            if (focusInSidebar()) event.preventDefault();
          }}
        >
          <SheetHeader className="h-11 flex-row items-center border-b py-0 pr-12 pl-0">
            <SheetTitle className="px-4">
              <Logo />
            </SheetTitle>
            <SheetDescription className="sr-only">Sidebar</SheetDescription>
          </SheetHeader>
          {/* Clicks bubble here from the sections' own buttons; not an interactive element itself. */}
          <div
            role="presentation"
            className={cn(SHELL_SCROLLER, "flex flex-col overflow-y-auto")}
            onClick={closeOnAction}
          >
            {/* The New menu's entries aren't buttons inside this box: it says when one was chosen. */}
            <Sidebar onAction={() => setMenuOpen(false)} />
          </div>
          {/* The sheet's way to Settings, in the footer so the header keeps only the close ×. */}
          <SidebarFooter>
            <SettingsButton labelled />
          </SidebarFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
