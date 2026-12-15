// A file tree beside what it opens: a PR's Files changed (docs/specs/ticket-page.md 7, T-75) and a
// project's files (docs/specs/file-view.md 6). The split, and the tree's rows. On a wide pane the
// two sit side by side in the kit's resizable panels: the handle between them drags, takes the
// arrow keys and resets on a double click, and the tree collapses to a strip at the left edge
// (its button, Enter on the handle, or a drag or arrow key on past the minimum). The panels stay
// mounted on a narrow pane too, so crossing between them keeps the content as it is.
//
// Who scrolls is the caller's: with `page`, the page the split sits in (the tree stays put
// beside it and scrolls on its own only when taller than its room, T-72; on a narrow pane it
// sits above the content and folds behind "Files"). Without, the split fills its box and
// each side scrolls on its own; a narrow pane shows one at a time.

import {
  ChevronRightIcon,
  FileIcon,
  FolderIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
} from "lucide-react";
import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { usePanelRef } from "react-resizable-panels";
import { TREE_WIDTH, type FileTreeStore } from "../../client/file-tree.ts";
import { Button } from "../components/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible.tsx";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "../components/resizable.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip.tsx";
import { cn } from "../lib/utils.ts";

/** The collapsed tree's strip, in px: one small button and the border. */
const STRIP = 34;
/** From this width (px) the tree sits beside the diffs. */
const WIDE = 768;
/** The least the content keeps beside the tree, in px. */
const CONTENT_MIN = 320;
/** How far an arrow key moves the handle, in px. */
const STEP = 16;

export function FileTreeSplit({
  store,
  tree,
  toolbar,
  count,
  page,
  narrow,
  title,
  children,
}: {
  /** The width and collapse, kept per place (`createFileTreeStore`). */
  store: FileTreeStore;
  tree: ReactNode;
  /** A fixed part above the tree, e.g. a name filter; hidden while collapsed. */
  toolbar?: ReactNode;
  /** How many files the tree lists, when that is known. */
  count?: number;
  /** The page around the split scrolls; `top` is where the tree sticks below its top, in px. */
  page?: { top: number };
  /**
   * Without `page`: which side a narrow pane shows, and the "Files" button's change of it.
   * The caller keeps it, since choosing a file shows the file; no `onChange` when there is no
   * other side yet.
   */
  narrow?: { tree: boolean; onChange?: (tree: boolean) => void };
  /** Names the tree on a wide pane, e.g. its project; "Files" when not given. */
  title?: string;
  /** What the tree opens. */
  children: ReactNode;
}) {
  const saved = useSyncExternalStore(store.subscribe, store.get);
  const sides = page === undefined;
  const [initial] = useState(saved);
  const group = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const panel = usePanelRef();
  const [wide, setWide] = useState(false);
  // As saved, or as a drag that isn't let go yet has it.
  const [collapsed, setCollapsed] = useState(saved.collapsed);
  useRoomBelow(nav, handle, page?.top);
  /** Moves the panel to what is saved, as far as the pane has room for it. */
  const place = useEffectEvent(() => {
    if (!wide) return;
    if (saved.collapsed) panel.current?.collapse();
    else panel.current?.resize(saved.width);
  });
  // Saved by a button here, or by the same tree open in the other pane or another window.
  useLayoutEffect(() => {
    setCollapsed(saved.collapsed);
    place();
  }, [wide, saved]);
  // The pane's width: read before the first paint, then followed, so a tree squeezed by a
  // narrow pane gets its width back with the room.
  useLayoutEffect(() => {
    const box = group.current;
    if (!box) return;
    let width = box.clientWidth;
    setWide(width >= WIDE);
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(() => {
      if (box.clientWidth === width) return;
      width = box.clientWidth;
      setWide(width >= WIDE);
      place();
    });
    seen.observe(box);
    return () => seen.disconnect();
  }, []);
  const panelId = useId();
  const listId = useId();
  const toggle = () => store.change({ collapsed: !collapsed });
  /**
   * Enter and the arrows, before the library's own: its steps are a share of the pane (up to
   * 90px), and it opens the collapsed tree at the minimum, not at its width. Home and End
   * stay the library's.
   */
  const onKey = (e: KeyboardEvent) => {
    const shown = panel.current?.getSize().inPixels ?? saved.width;
    if (e.key === "Enter" || (e.key === "ArrowRight" && collapsed)) toggle();
    else if (e.key === "ArrowRight") store.change({ width: shown + STEP });
    else if (e.key === "ArrowLeft" && shown <= TREE_WIDTH.min) store.change({ collapsed: true });
    else if (e.key === "ArrowLeft") store.change({ width: shown - STEP });
    else return;
    e.preventDefault();
  };
  // One side at a time: the other stays mounted, hidden.
  const oneSide = sides && !wide;
  const treeShown = oneSide ? narrow?.tree === true : !collapsed;
  // The file shown may have been chosen while the list was hidden, where nothing scrolls.
  useLayoutEffect(() => {
    if (!sides || !treeShown) return;
    const row = nav.current?.querySelector('[aria-current="true"]');
    row?.scrollIntoView?.({ block: "nearest" });
  }, [sides, treeShown]);
  const filesButton = (
    <Button
      variant="ghost"
      size="sm"
      aria-expanded={treeShown}
      aria-controls={listId}
      className="group w-full shrink-0 justify-start focus-visible:ring-inset aria-expanded:bg-transparent"
      onClick={() => (oneSide ? narrow?.onChange?.(!treeShown) : toggle())}
    >
      <ChevronRightIcon className="transition-transform group-aria-expanded:rotate-90" />
      Files{count === undefined ? "" : ` (${count})`}
    </Button>
  );
  const label = collapsed ? "Show the file tree" : "Hide the file tree";
  return (
    <ResizablePanelGroup
      elementRef={group}
      // With `page` it scrolls, not the panels, and the tree sticks to its scroller.
      style={sides ? undefined : { height: "auto", overflow: "visible" }}
      // The library keeps touches to scrolling up and down; pinching to zoom stays possible.
      className={cn(
        "touch-auto!",
        sides && "min-h-0 flex-1",
        !wide && (sides ? "flex-col!" : "block!"),
        oneSide && (treeShown ? TREE_FILLS : CONTENT_FILLS),
      )}
      onLayoutChange={() => {
        if (wide && panel.current) setCollapsed(panel.current.isCollapsed());
      }}
      onLayoutChanged={(layout, { isUserInteraction }) => {
        // A narrower pane squeezes the tree too; only the person's own resize is remembered.
        if (!isUserInteraction || !panel.current || !group.current || !handle.current) return;
        if (panel.current.isCollapsed()) return store.change({ collapsed: true });
        // From the layout: after a key press the panel itself has yet to take its new width.
        const room = group.current.clientWidth - handle.current.offsetWidth;
        store.change({ collapsed: false, width: ((layout[panelId] ?? 0) / 100) * room });
      }}
    >
      <ResizablePanel
        id={panelId}
        panelRef={panel}
        collapsible
        collapsedSize={STRIP}
        defaultSize={initial.collapsed ? STRIP : initial.width}
        minSize={TREE_WIDTH.min}
        maxSize={TREE_WIDTH.max}
        groupResizeBehavior="preserve-pixel-size"
        style={{ overflow: sides ? "hidden" : "visible" }}
        className="min-w-0 touch-auto!"
      >
        <nav
          ref={nav}
          aria-label="Files"
          className={cn(
            "min-w-0 rounded-lg border text-xs",
            sides
              ? "flex h-full min-h-0 flex-col overflow-hidden"
              : // The scroll padding keeps a focused row clear of the sticky header.
                wide
                ? "sticky max-h-(--room) scroll-pt-8 overflow-y-auto"
                : "mb-4",
          )}
          style={wide && page ? { top: page.top } : undefined}
        >
          {wide ? (
            <div
              className={cn(
                "sticky top-0 z-1 flex shrink-0 items-center bg-background p-1",
                collapsed ? "justify-center" : "justify-between ps-2",
              )}
            >
              {!collapsed && (
                <span className="truncate text-muted-foreground">{title ?? "Files"}</span>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={label}
                    aria-expanded={!collapsed}
                    aria-controls={listId}
                    className="aria-expanded:bg-transparent"
                    onClick={toggle}
                  >
                    {collapsed ? <PanelLeftOpenIcon /> : <PanelLeftCloseIcon />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
              </Tooltip>
            </div>
          ) : oneSide && !narrow?.onChange ? (
            <p className="shrink-0 truncate px-2 py-1.5 text-sm font-medium">{title ?? "Files"}</p>
          ) : (
            filesButton
          )}
          {toolbar && treeShown && <div className="shrink-0 px-1 pb-1">{toolbar}</div>}
          {/* Hidden, not gone, so the folders keep their folds. */}
          <div
            id={listId}
            hidden={!treeShown}
            className={cn("pb-1", sides && "min-h-0 flex-1 overflow-y-auto")}
          >
            {tree}
          </div>
        </nav>
      </ResizablePanel>
      {/* While narrow: invisible, not `hidden` (see the shell's right handle, web/src/App.tsx),
          and as wide as the panels, or the library, which pairs a handle with its panels once
          and by their places, would take it for the first and leave its keys dead when wide. */}
      <ResizableHandle
        elementRef={handle}
        withHandle={wide}
        disabled={!wide}
        // The library's own reset isn't told apart from a squeeze, so it wouldn't be remembered.
        disableDoubleClick
        onDoubleClick={() => store.change({ width: TREE_WIDTH.default, collapsed: false })}
        onKeyDownCapture={onKey}
        aria-label="Resize the file tree"
        aria-valuetext={collapsed ? "Collapsed" : `${saved.width} pixels`}
        title="Drag to resize, double-click to reset, Enter to hide or show"
        className={cn(
          "rounded-sm bg-transparent after:w-0.5 hover:after:bg-ring active:after:bg-ring",
          !wide
            ? cn("invisible w-full", sides && "h-2!")
            : sides
              ? "w-3"
              : "sticky max-h-(--room) w-4",
        )}
        style={wide && page ? { top: page.top } : undefined}
      />
      <ResizablePanel
        minSize={CONTENT_MIN}
        style={{ overflow: sides ? "hidden" : "visible" }}
        className="min-w-0 touch-auto!"
      >
        {sides ? (
          <div
            className={cn("flex h-full min-h-0 min-w-0 flex-col", oneSide && treeShown && "hidden")}
          >
            {children}
          </div>
        ) : (
          children
        )}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

/**
 * On a narrow pane without `page`: the side shown fills, the other takes what its row needs, over
 * the library's inline sizes. Set from the group: a panel's own class goes to a box inside it.
 */
const TREE_FILLS =
  "[&>[data-panel]]:min-h-0 [&>[data-panel]:first-child]:grow! [&>[data-panel]:not(:first-child)]:flex-none!";
const CONTENT_FILLS =
  "[&>[data-panel]]:min-h-0 [&>[data-panel]:first-child]:flex-none! [&>[data-panel]:not(:first-child)]:grow!";

/** The gap left under the tree, above the pane's foot. */
const FOOT_GAP = 12;

/**
 * Sets the box's `--room`, and the handle's beside it: the height from where it sits now (or will stick, `top`
 * below the scroller's top) down to the scroller's foot, less a gap; so the tree's own
 * scrollbar always ends inside the pane, before the page has scrolled too. Followed as the
 * page scrolls, the pane resizes and the content above changes, straight on the element so
 * a scroll doesn't render the tree again. Nothing without a `top` or a scroller around it.
 */
function useRoomBelow(
  ref: RefObject<HTMLElement | null>,
  handle: RefObject<HTMLElement | null>,
  top: number | undefined,
) {
  // Before the first paint, so the tree never shows a frame without its cap.
  useLayoutEffect(() => {
    const box = ref.current;
    if (top === undefined) return;
    let scroller = box?.parentElement ?? null;
    while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    if (!box || !scroller || typeof ResizeObserver === "undefined") return;
    const at = scroller;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const pane = at.getBoundingClientRect();
      const from = Math.max(box.getBoundingClientRect().top, pane.top + top);
      const room = `${Math.max(0, pane.bottom - from - FOOT_GAP)}px`;
      box.style.setProperty("--room", room);
      handle.current?.style.setProperty("--room", room);
    };
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    at.addEventListener("scroll", soon, { passive: true });
    const seen = new ResizeObserver(soon);
    seen.observe(at);
    if (at.firstElementChild) seen.observe(at.firstElementChild);
    return () => {
      at.removeEventListener("scroll", soon);
      seen.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [ref, handle, top]);
}

// ---- The rows ---------------------------------------------------------------------------

/** How far a row sits in: a step a level, and a file past its folder's chevron. */
const inset = (depth: number, file: boolean) => ({
  paddingInlineStart: `${(file ? 1.5 : 0.5) + depth * 0.75}rem`,
});

const row =
  "h-6 w-full min-w-0 justify-start gap-1 rounded-none font-normal focus-visible:ring-inset";

/** A list of rows: the tree itself, and what a folder holds. */
export function FileTreeList({
  children,
  ...props
}: {
  children: ReactNode;
  "aria-label"?: string;
}) {
  return (
    <ul className="flex min-w-0 flex-col" {...props}>
      {children}
    </ul>
  );
}

/** A folder's row, opening what it holds (`children`, a FileTreeList) under it. */
export function FileTreeFolder({
  name,
  path,
  depth,
  children,
  ...open
}: {
  name: string;
  path: string;
  depth: number;
  children: ReactNode;
} & (
  | { defaultOpen: true; open?: undefined }
  | { open: boolean; onOpenChange: (open: boolean) => void; defaultOpen?: undefined }
)) {
  return (
    <li className="min-w-0">
      <Collapsible {...open}>
        <CollapsibleTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className={cn(row, "group aria-expanded:bg-transparent")}
            style={inset(depth, false)}
          >
            <ChevronRightIcon className="transition-transform group-aria-expanded:rotate-90" />
            <FolderIcon className="text-muted-foreground" />
            <span className="truncate" title={path}>
              {name}
            </span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>{children}</CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/** A file's row; `current` marks the one shown beside the tree. */
export function FileTreeFile({
  name,
  title,
  depth,
  tone = "text-muted-foreground",
  icon: Icon = FileIcon,
  current = false,
  disabled = false,
  trailing,
  onSelect,
}: {
  name: string;
  /** The row's tooltip: its whole path and what is said of it. */
  title: string;
  depth: number;
  /** The icon's text class, e.g. a status tone; `title` says it in words. */
  tone?: string;
  icon?: ComponentType<{ className?: string }>;
  current?: boolean;
  /** Shown, not opened (a link that leads elsewhere); `title` says why. */
  disabled?: boolean;
  trailing?: ReactNode;
  onSelect?: () => void;
}) {
  const at = useRef<HTMLLIElement>(null);
  // The file shown comes into view, as when the tree opens at it; a row in view stays put.
  useLayoutEffect(() => {
    if (current) at.current?.scrollIntoView?.({ block: "nearest" });
  }, [current]);
  return (
    <li ref={at} className="min-w-0">
      <Button
        variant="ghost"
        size="xs"
        className={cn(
          row,
          current && "bg-accent text-accent-foreground",
          disabled && "cursor-default text-muted-foreground hover:bg-transparent",
        )}
        style={inset(depth, true)}
        title={title}
        aria-current={current ? "true" : undefined}
        aria-disabled={disabled || undefined}
        onClick={disabled ? undefined : onSelect}
      >
        <Icon className={tone} />
        <span className="min-w-0 flex-1 truncate text-start">{name}</span>
        {trailing}
      </Button>
    </li>
  );
}
