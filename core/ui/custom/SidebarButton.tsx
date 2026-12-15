// The sidebar's one row (T-1): every row the shell and the features put in the
// sidebar's top area and foot is a SidebarButton, so they line up by
// construction. One anatomy: the panel's full width, 28px high, 4px in like
// the tree's rows, a 16px icon column over the tree's chevrons, the label after it,
// and an optional trailing part (a count, a status, a chevron) at the end.
// `line` draws a secondary line (a warning): the same columns in `text-xs`,
// wrapping where its text is long; a quiet one-line row (the default
// provider) passes `text-xs text-muted-foreground` instead. The entry
// for the view shown passes `aria-current`; the shell styles it like a
// selected row. Works as a menu or card trigger (`asChild` parents).

import type { ComponentProps, ReactNode } from "react";
import { Button } from "../components/button.tsx";
import { cn } from "../lib/utils.ts";

export function SidebarButton({
  icon,
  trailing,
  line = false,
  variant = "ghost",
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "size" | "asChild"> & {
  /** In the 16px column; a Lucide icon is drawn at 16px, muted unless it sets a colour. */
  icon?: ReactNode;
  /** At the row's end: a count badge, a status label, a chevron. */
  trailing?: ReactNode;
  /** A quieter secondary line: `text-xs`, its text wrapping where it is long. */
  line?: boolean;
}) {
  return (
    <Button
      variant={variant}
      size="sm"
      {...props}
      data-slot="sidebar-button"
      className={cn(
        // 4px in, like the tree's rows, so the icon column sits over the tree's chevrons.
        "w-full justify-start gap-2 px-1 text-start font-normal",
        // Variant `sm` sets 14px icons; the row keeps 16px.
        "[&_svg:not([class*='size-'])]:size-4",
        line ? "h-auto min-h-7 items-start py-1.5 text-xs whitespace-normal" : "h-7 text-sm",
        className,
      )}
    >
      {icon !== undefined && (
        <span
          aria-hidden
          // Muted unless the icon sets a colour; `text-current` takes the row's own (a warning's tone).
          className="flex size-4 shrink-0 items-center justify-center [&_svg:not([class*='text-'])]:text-muted-foreground"
        >
          {icon}
        </span>
      )}
      <span className={cn("min-w-0 flex-1", line ? "break-words" : "truncate")}>{children}</span>
      {trailing !== undefined && trailing !== null && (
        <span className="flex shrink-0 items-center gap-1.5">{trailing}</span>
      )}
    </Button>
  );
}
