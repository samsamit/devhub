// A settings row's actions (dev-hub-ui "Row actions"): one list feeds a
// right-click ContextMenu and a "…" DropdownMenu shown on hover and focus.
// Every action opens a dialog, so it runs once the menu has closed and
// handed focus back; otherwise the closing menu takes the dialog's focus.

import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  cn,
} from "@dev-hub/core/ui";
import { MoreHorizontalIcon } from "lucide-react";
import { useRef, type ReactNode } from "react";

export type RowAction = { label: string; onSelect: () => void; destructive?: boolean };

/** Runs a menu item's action after the menu closes; pass `onCloseAutoFocus` to the menu content. */
export function useAfterClose() {
  const pending = useRef<(() => void) | null>(null);
  return {
    later: (run: () => void) => () => (pending.current = run),
    onCloseAutoFocus: (event: Event) => {
      const run = pending.current;
      if (!run) return;
      pending.current = null;
      event.preventDefault();
      run();
    },
  };
}

export function RowMenu({
  label,
  actions,
  className,
  children,
}: {
  /** What the row is, for the "…" button's label. */
  label: string;
  actions: RowAction[];
  className?: string;
  children: ReactNode;
}) {
  const { later, onCloseAutoFocus } = useAfterClose();
  const row = cn("group/row flex min-w-0 items-center gap-2", className);
  // A row without actions keeps the "…" button's place, so badges line up across rows.
  if (actions.length === 0) {
    return (
      <div className={row}>
        {children}
        <span aria-hidden className="size-6 shrink-0" />
      </div>
    );
  }
  const variant = (a: RowAction) => (a.destructive ? "destructive" : "default");
  // Sized to the items, not the small trigger, and kept off the window's edge (Radix flips it).
  const content = { className: "w-auto min-w-40", collisionPadding: 8, onCloseAutoFocus };
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className={row}>
          {children}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Actions for ${label}`}
                title="Actions"
                className="shrink-0 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-open:opacity-100 pointer-coarse:opacity-100"
              >
                <MoreHorizontalIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" {...content}>
              {actions.map((a) => (
                <DropdownMenuItem key={a.label} variant={variant(a)} onSelect={later(a.onSelect)}>
                  {a.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent {...content}>
        {actions.map((a) => (
          <ContextMenuItem key={a.label} variant={variant(a)} onSelect={later(a.onSelect)}>
            {a.label}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
