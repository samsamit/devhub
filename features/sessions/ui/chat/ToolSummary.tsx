// Claude Code's own sentence for a batch of tool calls, with the calls it
// covers folded under it and one click away. dev-hub writes no summaries: the
// sentence shows only when Claude Code sent one. The transcript memoizes it
// on its item and its calls (rows.ts keeps unchanged rows).

import { Trace, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@dev-hub/core/ui";
import { ListChecksIcon } from "lucide-react";
import type { ChatItem } from "../../chat.ts";
import { ExpandableLine } from "./ExpandableLine.tsx";
import { ToolCall } from "./ToolCall.tsx";

type ToolItem = Extract<ChatItem, { kind: "tool" }>;

const none: readonly ToolItem[] = [];

/** "3 calls", "2 calls, 1 failed", "1 call, running". */
function countsOf(tools: readonly ToolItem[]): string {
  const calls = `${tools.length} ${tools.length === 1 ? "call" : "calls"}`;
  const failed = tools.filter((t) => t.status === "error").length;
  if (failed > 0) return `${calls}, ${failed} failed`;
  return tools.some((t) => t.status === "running") ? `${calls}, running` : calls;
}

export function ToolSummary({
  item,
  tools = none,
  onOpenSubsession,
}: {
  item: Extract<ChatItem, { kind: "summary" }>;
  /** The tool calls folded under the sentence; none shows the sentence alone. */
  tools?: readonly ToolItem[];
  onOpenSubsession: (subsessionId: string) => void;
}) {
  const failed = tools.some((t) => t.status === "error");
  const line = (
    // The sentence stays calm: a failed call marks the count, not the whole batch.
    <TraceLine>
      <TraceIcon>
        <ListChecksIcon />
      </TraceIcon>
      <TraceTitle title={item.text}>{item.text}</TraceTitle>
      {tools.length > 0 ? (
        <TraceDescription className={failed ? "text-destructive" : undefined}>
          {countsOf(tools)}
        </TraceDescription>
      ) : null}
    </TraceLine>
  );
  if (tools.length === 0) return <Trace>{line}</Trace>;
  return (
    <Trace>
      <ExpandableLine line={line} contentClassName="flex flex-col gap-3">
        {tools.map((tool) => (
          <ToolCall key={tool.id} item={tool} onOpenSubsession={onOpenSubsession} />
        ))}
      </ExpandableLine>
    </Trace>
  );
}
