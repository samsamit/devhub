// A parent session's relay steps folded into one quiet line: the user wrote to
// a subagent, the parent passed it on (and commented on the answer). The
// message and the answer live in the subsession, which "Open" shows; the
// steps stay one click away. Memoized on its row (rows.ts keeps unchanged rows).

import {
  Button,
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@dev-hub/core/ui";
import { CornerDownRightIcon } from "lucide-react";
import { memo, useState, type ComponentType } from "react";
import { ChatItemView, type ChatActions } from "./ChatItemView.tsx";
import type { TranscriptRow } from "./rows.ts";

/** Renders a subsession's title, live (the transcript itself knows only ids). */
export type SubsessionTitle = ComponentType<{ id: string }>;

const Fallback: SubsessionTitle = () => "a subagent";

export const RelayGroup = memo(function RelayGroup({
  row,
  actions,
  Title = Fallback,
}: {
  row: Extract<TranscriptRow, { kind: "relay" }>;
  actions: ChatActions;
  Title?: SubsessionTitle;
}) {
  const [open, setOpen] = useState(false);
  const last = row.items.at(-1);
  const running = last?.kind !== "result" && last?.kind !== "system";
  const steps = row.items.length;
  return (
    <Trace>
      <TraceCollapsible open={open} onOpenChange={setOpen} className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <TraceCollapsibleTrigger
            className="min-w-0"
            {...(open ? {} : { "aria-controls": undefined })}
          >
            <TraceLine status={running ? "running" : undefined}>
              <TraceIcon>
                <CornerDownRightIcon />
              </TraceIcon>
              <TraceTitle>
                You wrote to{" "}
                <span className="text-foreground">
                  <Title id={row.relayFor} />
                </span>
              </TraceTitle>
              <TraceDescription>
                {steps} {steps === 1 ? "step" : "steps"}
              </TraceDescription>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <Button
            size="xs"
            variant="ghost"
            className="shrink-0 text-muted-foreground"
            onClick={() => actions.onOpenSubsession(row.relayFor)}
          >
            Open
          </Button>
        </div>
        {open ? (
          <TraceCollapsibleContent className="flex flex-col gap-3">
            {row.items.map((item) => (
              <ChatItemView key={item.id} item={item} actions={actions} />
            ))}
          </TraceCollapsibleContent>
        ) : null}
      </TraceCollapsible>
    </Trace>
  );
});
