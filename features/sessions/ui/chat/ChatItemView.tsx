// One chat item, by kind. Memoized: it re-renders only when its item object
// changes (the store gives a changed item a new object and keeps the rest).

import { memo } from "react";
import type { ChatItem } from "../../chat.ts";
import {
  AssistantMessage,
  ResultFooter,
  SystemNotice,
  Thinking,
  UserMessage,
} from "./messages.tsx";
import { PermissionCard, type PermissionDecision } from "./PermissionCard.tsx";
import { QuestionCard, type QuestionAnswers } from "./QuestionCard.tsx";
import { ToolCall, type SubsessionControls, type SubsessionProgress } from "./ToolCall.tsx";
import { ToolSummary } from "./ToolSummary.tsx";

/** What the transcript's items can ask for. Keep the object stable across renders. */
export type ChatActions = {
  onOpenSubsession: (subsessionId: string) => void;
  /** The answer callbacks may return a promise; a rejection re-enables the card with its error. */
  onAnswerPermission: (requestId: string, decision: PermissionDecision) => Promise<unknown> | void;
  onAnswerQuestion: (requestId: string, answers: QuestionAnswers) => Promise<unknown> | void;
  onDeclineQuestion: (requestId: string) => Promise<unknown> | void;
  /** An image the user sent, as a data URL. */
  loadAttachment: (attachmentId: string) => Promise<string>;
};

export const ChatItemView = memo(function ChatItemView({
  item,
  actions,
  queued = false,
  subsessionControls,
  subsessionProgress,
}: {
  item: ChatItem;
  actions: ChatActions;
  /** A user message Claude hasn't read yet. */
  queued?: boolean;
  /** Shown on a subagent's row; keep it stable (a module-level component). */
  subsessionControls?: SubsessionControls;
  /** Shown under a running subagent's row; keep it stable (a module-level component). */
  subsessionProgress?: SubsessionProgress;
}) {
  switch (item.kind) {
    case "user":
      return <UserMessage item={item} queued={queued} loadAttachment={actions.loadAttachment} />;
    case "assistant":
      return <AssistantMessage item={item} />;
    case "thinking":
      return <Thinking item={item} />;
    case "tool":
      return (
        <ToolCall
          item={item}
          onOpenSubsession={actions.onOpenSubsession}
          Controls={subsessionControls}
          Progress={subsessionProgress}
        />
      );
    case "summary":
      // Inside a relay line; elsewhere rows.ts folds its calls under it.
      return <ToolSummary item={item} onOpenSubsession={actions.onOpenSubsession} />;
    case "permission":
      return <PermissionCard item={item} onAnswer={actions.onAnswerPermission} />;
    case "question":
      return (
        <QuestionCard
          item={item}
          onAnswer={actions.onAnswerQuestion}
          onDecline={actions.onDeclineQuestion}
        />
      );
    case "system":
      return <SystemNotice item={item} />;
    case "result":
      return <ResultFooter item={item} />;
  }
});
