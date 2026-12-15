// A Trace line that expands to its detail. The detail mounts only while open:
// a closed Radix CollapsibleContent still mounts and measures itself (a
// getComputedStyle and a style write per row), which adds up across a long
// transcript and dozens of sessions.

import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  cn,
} from "@dev-hub/core/ui";
import { useState, type ReactNode } from "react";

export function ExpandableLine({
  line,
  children,
  defaultOpen = false,
  className,
  contentClassName,
}: {
  /** The TraceLine. */
  line: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  contentClassName?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <TraceCollapsible open={open} onOpenChange={setOpen} className={cn("min-w-0", className)}>
      {/* While closed there is no content element for aria-controls to name. */}
      <TraceCollapsibleTrigger {...(open ? {} : { "aria-controls": undefined })}>
        {line}
      </TraceCollapsibleTrigger>
      {open ? (
        <TraceCollapsibleContent className={contentClassName}>{children}</TraceCollapsibleContent>
      ) : null}
    </TraceCollapsible>
  );
}
