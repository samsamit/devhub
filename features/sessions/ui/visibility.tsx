// Visibility (board v0): a session's context meter, a ring in the composer
// beside Send. Shown directly: how full the window is (the ring, amber near
// the limit). On hover or focus: the token counts and percent (dev-hub-ui,
// "Shown directly vs. on hover"). The account is in `Account.tsx`.

import {
  InputGroupButton,
  ProgressRing,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from "@dev-hub/core/ui";
import type { SessionSummary } from "../chat.ts";
import { CONTEXT_WARN_PERCENT, contextPercent, formatTokens } from "../usage.ts";

/** A session's context window use as a ring; counts and percent on hover. */
export function ContextMeter({ context }: { context: SessionSummary["context"] }) {
  if (!context) return null;
  const percent = contextPercent(context);
  const near = percent >= CONTEXT_WARN_PERCENT;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <InputGroupButton
          size="icon-xs"
          aria-label={`Context ${percent}% used${near ? ", near the limit" : ""}`}
          className={cn(near ? "text-status-warning" : "text-muted-foreground")}
        >
          <ProgressRing value={percent} />
        </InputGroupButton>
      </TooltipTrigger>
      <TooltipContent className="max-w-64 flex-col items-start gap-0.5">
        <span className="font-medium tabular-nums">
          {formatTokens(context.usedTokens)} of {formatTokens(context.maxTokens)} tokens
        </span>
        <span className="tabular-nums">{percent}% of the context window</span>
        <span>
          {near ? "Near the limit: " : ""}Claude Code compacts the conversation automatically when
          it's full.
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
