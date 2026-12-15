// A progress value as a small ring, for a meter that sits among icon buttons
// (the composer's context meter). It is shadcn's Progress (the Radix
// primitive, so the same progressbar semantics) drawn as a circle: shadcn has
// no circular progress, and its radial charts pull in recharts for one arc.

import { Progress as ProgressPrimitive } from "radix-ui";
import { cn } from "../lib/utils.ts";

const R = 6;
const CIRCUMFERENCE = 2 * Math.PI * R;

/**
 * `value` is 0–100 (clamped). The arc takes `currentColor` (style it with a
 * text token, e.g. `text-status-warning`); the track is `border`, so the ring
 * reads as a gauge, not a spinner. Size with `size-*`. It renders a `span`,
 * so it may sit inside a button.
 */
export function ProgressRing({
  value,
  className,
  ...props
}: Omit<React.ComponentProps<typeof ProgressPrimitive.Root>, "value" | "max" | "asChild"> & {
  value: number;
}) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <ProgressPrimitive.Root data-slot="progress-ring" value={clamped} max={100} asChild {...props}>
      <span className={cn("inline-block size-4 shrink-0", className)}>
        <svg viewBox="0 0 16 16" className="size-full -rotate-90" aria-hidden>
          <circle cx="8" cy="8" r={R} fill="none" strokeWidth="2" className="stroke-border" />
          <ProgressPrimitive.Indicator asChild>
            <circle
              cx="8"
              cy="8"
              r={R}
              fill="none"
              strokeWidth="2"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - clamped / 100)}
              className="stroke-current transition-[stroke-dashoffset] motion-reduce:transition-none"
            />
          </ProgressPrimitive.Indicator>
        </svg>
      </span>
    </ProgressPrimitive.Root>
  );
}
