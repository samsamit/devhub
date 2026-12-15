// DevHub's logo: a hub mark (one centre node joined to three projects) on a
// tile, plus the wordmark. Colours come from the sidebar tokens, so it follows
// light and dark.

import { cn } from "@dev-hub/core/ui";

export function LogoMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground",
        className,
      )}
    >
      <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor">
        <g strokeWidth={2} strokeLinecap="round">
          <path d="M12 12V6.5M12 12l4.8 2.8M12 12l-4.8 2.8" />
        </g>
        <circle cx={12} cy={12} r={3} fill="currentColor" stroke="none" />
        <circle cx={12} cy={4.5} r={2.25} strokeWidth={1.75} />
        <circle cx={18.5} cy={15.75} r={2.25} strokeWidth={1.75} />
        <circle cx={5.5} cy={15.75} r={2.25} strokeWidth={1.75} />
      </svg>
    </span>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <LogoMark />
      <span className="text-sm font-semibold tracking-tight">
        Dev<span className="text-muted-foreground">Hub</span>
      </span>
    </span>
  );
}
