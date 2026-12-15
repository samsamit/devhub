// Pieces the harness views share: the scope badge, text cut with a tooltip,
// and the loading and error states.

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Skeleton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from "@dev-hub/core/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { SCOPE_HINT, SCOPE_LABEL } from "./format.ts";
import type { Scope } from "./types.ts";

/**
 * Where something comes from, with what that means (and the file, when given)
 * on hover. Inside a button pass `focusable={false}`: a focusable element
 * can't sit in another.
 */
export function ScopeBadge({
  scope,
  file,
  focusable = true,
}: {
  scope: Scope;
  /** The file it comes from, shown in the tooltip. */
  file?: string;
  focusable?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="outline" tabIndex={focusable ? 0 : undefined}>
          {SCOPE_LABEL[scope]}
        </Badge>
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5">
        <span>{SCOPE_HINT[scope]}</span>
        {file && <span className="font-mono wrap-anywhere">{file}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

const CLAMP = { 1: "truncate", 2: "line-clamp-2", 3: "line-clamp-3" } as const;

/**
 * Text cut to one line (or 2 or 3) where room runs out; hovering it, or
 * focusing it, shows the whole text in a tooltip, only when something was
 * cut. For detail looked up now and then (paths, long descriptions), never for
 * what the user acts on. Inside a button pass `focusable={false}`.
 */
export function Clipped({
  text,
  lines = 1,
  focusable = true,
  className,
}: {
  text: string;
  lines?: keyof typeof CLAMP;
  focusable?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [isCut, setIsCut] = useState(false);
  const cut = () => {
    const el = ref.current;
    return !!el && (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight);
  };
  // Whether it is cut changes with the pane's width; only cut text takes keyboard focus.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !focusable || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setIsCut(cut()));
    observer.observe(el);
    return () => observer.disconnect();
  }, [focusable, text]);
  return (
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && cut())}>
      <TooltipTrigger asChild>
        <span
          ref={ref}
          tabIndex={focusable && isCut ? 0 : undefined}
          className={cn("block min-w-0 rounded-sm", CLAMP[lines], className)}
        >
          {text}
        </span>
      </TooltipTrigger>
      {/* max-w-sm plus the padding fits a 420px screen, so the full text is never cut itself. */}
      <TooltipContent collisionPadding={8} className="max-w-sm whitespace-pre-wrap wrap-anywhere">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}

/** A label plus a status tone (never colour alone). */
export function ProblemBadge({ count }: { count: number }) {
  return (
    <Badge className="bg-status-warning-soft text-status-warning">
      {count === 1 ? "1 problem" : `${count} problems`}
    </Badge>
  );
}

export function OverriddenBadge() {
  return <Badge className="bg-status-neutral-soft text-status-neutral">Overridden</Badge>;
}

export function LoadError({
  title,
  message,
  retry,
  close,
}: {
  title: string;
  message: string;
  retry: () => void;
  /** Closes the view, for a target that may be gone. */
  close?: () => void;
}) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span className="wrap-break-word">{message}</span>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={retry}>
            Retry
          </Button>
          {close && (
            <Button variant="outline" size="sm" onClick={close}>
              Close
            </Button>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}

export function RowsSkeleton({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-2" aria-busy="true" aria-label={label}>
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}
