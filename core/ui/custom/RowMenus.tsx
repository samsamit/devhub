// A row's actions (dev-hub-ui "Row actions"): one action list feeds both
// a right-click ContextMenu and a "…" DropdownMenu shown on hover and focus
// (and always on touch screens). Used by the sessions tree and the tickets section;
// sidebar rows float it over their end (`overlay`) so it takes no width.
// ActionsMenu is the "…" alone, always in view, for a page header.

import { MoreHorizontalIcon, type LucideIcon } from "lucide-react";
import { useRef, type ComponentType, type ReactElement, type ReactNode } from "react";
import { formatShortcut, isMac } from "../../client/keys.ts";
import { Button } from "../components/button.tsx";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "../components/context-menu.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../components/dropdown-menu.tsx";
import { cn } from "../lib/utils.ts";

/** A shortcut as menu text: "⇧⌘O" on macOS, "Ctrl+Shift+O" elsewhere. */
const shortcutText = (keys: string) => formatShortcut(keys, isMac);

export type RowAction =
  | {
      type: "item";
      label: string;
      icon?: LucideIcon;
      onSelect: () => void;
      destructive?: boolean;
      disabled?: boolean;
      /** The key that does this on the focused row (tree-nav.ts), shown at the item's end. */
      shortcut?: string;
      /**
       * Run once the menu has closed, instead of on select: for an action that
       * puts focus somewhere (an inline rename field, a dialog), which the
       * closing menu would otherwise take back.
       */
      afterClose?: boolean;
    }
  | { type: "separator" }
  | { type: "sub"; label: string; icon?: LucideIcon; items: RowAction[] };

type Parts = {
  Shortcut: ComponentType<{ children: ReactNode }>;
  Item: ComponentType<{
    onSelect?: () => void;
    variant?: "default" | "destructive";
    disabled?: boolean;
    children: ReactNode;
  }>;
  Separator: ComponentType;
  Sub: ComponentType<{ children: ReactNode }>;
  SubTrigger: ComponentType<{ children: ReactNode }>;
  SubContent: ComponentType<{ children: ReactNode }>;
};

const contextParts: Parts = {
  Shortcut: ContextMenuShortcut,
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
};

const dropdownParts: Parts = {
  Shortcut: DropdownMenuShortcut,
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
  Sub: DropdownMenuSub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
};

/** Rendered only while a menu is open, so `actions` reads the state of that moment. */
function MenuItems({
  actions,
  parts,
  defer,
}: {
  actions: readonly RowAction[] | (() => readonly RowAction[]);
  parts: Parts;
  defer: (run: () => void) => void;
}) {
  const { Item, Separator, Sub, SubTrigger, SubContent, Shortcut } = parts;
  const list = typeof actions === "function" ? actions() : actions;
  return list.map((action, i) => {
    if (action.type === "separator") return <Separator key={`sep-${i}`} />;
    const Icon = action.icon;
    if (action.type === "sub") {
      return (
        <Sub key={action.label}>
          <SubTrigger>
            {Icon ? <Icon /> : null}
            {action.label}
          </SubTrigger>
          <SubContent>
            <MenuItems actions={action.items} parts={parts} defer={defer} />
          </SubContent>
        </Sub>
      );
    }
    return (
      <Item
        key={action.label}
        onSelect={action.afterClose ? () => defer(action.onSelect) : action.onSelect}
        disabled={action.disabled}
        variant={action.destructive ? "destructive" : "default"}
      >
        {Icon ? <Icon /> : null}
        {action.label}
        {action.shortcut ? <Shortcut>{shortcutText(action.shortcut)}</Shortcut> : null}
      </Item>
    );
  });
}

/**
 * Holds an `afterClose` item until its menu has closed, then runs it in place
 * of the menu's own focus return, so focus lands where the item puts it.
 */
export function useDeferred() {
  const deferred = useRef<(() => void) | null>(null);
  const defer = (run: () => void) => (deferred.current = run);
  const onCloseAutoFocus = (event: Event) => {
    const run = deferred.current;
    if (!run) return;
    deferred.current = null;
    event.preventDefault();
    run();
  };
  return { defer, onCloseAutoFocus };
}

/**
 * An action list as a right-click menu's items, for a menu of its own (a
 * mention chip's): the same renderer as the row menus, so the two look alike.
 */
export function ContextActionItems({
  actions,
  defer,
}: {
  actions: readonly RowAction[];
  defer: (run: () => void) => void;
}) {
  return <MenuItems actions={actions} parts={contextParts} defer={defer} />;
}

/** A "…" button always in view (a page header's), or a button of the caller's, opening an action list. */
export function ActionsMenu({
  label,
  actions,
  trigger,
}: {
  /** Called when the menu opens. */
  actions: () => readonly RowAction[];
} & (
  | {
      /** The button's label, e.g. "Ticket actions". */
      label: string;
      trigger?: never;
    }
  | {
      label?: never;
      /** A Button in place of the "…" (a split button's arrow); it carries its own label. */
      trigger: ReactElement;
    }
)) {
  const { defer, onCloseAutoFocus } = useDeferred();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <Button variant="ghost" size="icon-sm" aria-label={label} className="shrink-0">
            <MoreHorizontalIcon />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto min-w-44"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <MenuItems actions={actions} parts={dropdownParts} defer={defer} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The overlay's backdrop matches what the row shows under it: the sidebar at
 * rest, the hovered item's colour while hovered (`--row-hover`, a copy of the
 * ghost Button's hover in core/ui/components/button.tsx: keep the two in
 * step), its accent when it is the open item. `--row-fade` carries it to the
 * fade. On touch the row keeps room for the "…" instead.
 */
const overlayRow = cn(
  "relative pointer-coarse:pe-8",
  "[--row-hover:var(--color-muted)] dark:[--row-hover:color-mix(in_oklch,var(--color-muted)_50%,var(--color-sidebar))]",
  "[--row-fade:var(--color-sidebar)] hover:[--row-fade:var(--row-hover)]",
  "has-[[aria-current=page]]:[--row-fade:var(--color-sidebar-accent)] hover:has-[[aria-current=page]]:[--row-fade:var(--color-sidebar-accent)]",
  // The row's item keeps its hover look while the pointer is on the "…".
  "[&:has([data-row-more]:hover)_:is([data-tree-item],[data-slot=sidebar-button]):not([aria-current=page])]:bg-(--row-hover)",
);

/**
 * Where the overlay's "…" sits: over the end of the row's first line (28px at
 * most, so a two-line ticket card keeps it by its title), on a fade of the
 * row's background. Shown on hover, on keyboard focus in the row and while
 * its menu is open; always on touch, with no fade as the row keeps room. Gone
 * while the row holds a field (an inline rename) and in pick mode, where it
 * would cover the end of the text or the pick outline.
 */
const overlayLayer = cn(
  "pointer-events-none absolute end-0 top-0 flex h-full max-h-7 items-center rounded-e-md ps-5 pe-0.5",
  "bg-linear-to-r from-transparent to-(--row-fade) to-45% pointer-coarse:bg-none",
  "opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 has-data-open:opacity-100 pointer-coarse:opacity-100",
  "group-has-[input]/row:hidden [[data-picking]_&]:hidden",
);

/** Wraps a row: right-click opens its actions, and a "…" button at its end opens the same list. */
export function RowMenus({
  label,
  actions,
  overlay = false,
  className,
  children,
}: {
  /** What the row is, for the "…" button's label. */
  label: string;
  /** Called when a menu opens. */
  actions: () => readonly RowAction[];
  /**
   * The "…" takes no width from the row: it floats over the row's end, on a
   * fade of the sidebar row's background, only while it shows (T-34). For
   * sidebar rows. Where it shows at all times (touch), the row keeps room for
   * it (`pointer-coarse:pe-8`).
   */
  overlay?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { defer, onCloseAutoFocus } = useDeferred();
  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Actions for ${label}`}
          title="Actions"
          data-row-more=""
          className={
            overlay
              ? "pointer-events-auto"
              : "shrink-0 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-open:opacity-100 pointer-coarse:opacity-100"
          }
        >
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-auto min-w-44"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <MenuItems actions={actions} parts={dropdownParts} defer={defer} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn("group/row flex min-w-0 items-center", overlay && overlayRow, className)}
        >
          {children}
          {overlay ? <span className={overlayLayer}>{menu}</span> : menu}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>
        <MenuItems actions={actions} parts={contextParts} defer={defer} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
