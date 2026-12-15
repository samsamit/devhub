// Claude asks to use a tool: what it wants to do (the diff for edits, the
// command for Bash), Allow / Deny, and the outcome once answered.

import {
  Badge,
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemHeader,
  ItemMedia,
  ItemTitle,
} from "@dev-hub/core/ui";
import { ShieldQuestionIcon } from "lucide-react";
import { useState } from "react";
import type { ChatItem } from "../../chat.ts";
import { settle } from "./settle.ts";
import { Edits, Output } from "./ToolCall.tsx";
import { isEditTool, str, toolLabel, toolTarget } from "./tool-input.ts";

type PermissionItem = Extract<ChatItem, { kind: "permission" }>;
export type PermissionDecision = "allow" | "deny";

/** What a permission asks, in a few words ("Edit src/a.ts", "Run a command"). */
export function ask(item: PermissionItem): string {
  const target = toolTarget(item.toolName, item.input);
  switch (item.toolName) {
    case "Edit":
    case "MultiEdit":
      return `Edit ${target}`;
    case "Write":
      return `Write ${target}`;
    case "Bash":
      return "Run a command";
    case "WebFetch":
      return `Fetch ${target}`;
    default:
      return target
        ? `Use ${toolLabel(item.toolName)}: ${target}`
        : `Use ${toolLabel(item.toolName)}`;
  }
}

function What({ item }: { item: PermissionItem }) {
  if (isEditTool(item.toolName)) return <Edits name={item.toolName} input={item.input} />;
  if (item.toolName === "Bash") {
    const description = str(item.input, "description");
    return (
      <>
        {description ? <ItemDescription>{description}</ItemDescription> : null}
        <Output text={str(item.input, "command")} />
      </>
    );
  }
  return <Output title="Input" text={JSON.stringify(item.input, null, 2)} />;
}

export function PermissionCard({
  item,
  onAnswer,
}: {
  item: PermissionItem;
  /** A rejected promise re-enables the buttons and shows its error. */
  onAnswer: (requestId: string, decision: PermissionDecision) => Promise<unknown> | void;
}) {
  // Disables the buttons between the click and the answered item arriving.
  const [sent, setSent] = useState<PermissionDecision | null>(null);
  const [error, setError] = useState<string>();
  const pending = item.status === "pending";
  const answer = (decision: PermissionDecision) => {
    setSent(decision);
    setError(undefined);
    settle(
      () => onAnswer(item.requestId, decision),
      (message) => {
        setSent(null);
        setError(message);
      },
    );
  };
  return (
    <Item
      variant="outline"
      role="group"
      aria-label="Permission request"
      className="flex-col flex-nowrap items-stretch"
    >
      <ItemHeader className="items-start">
        <ItemMedia variant="icon">
          <ShieldQuestionIcon />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="w-full min-w-0">
            <span className="truncate" title={ask(item)}>
              {ask(item)}
            </span>
          </ItemTitle>
          <ItemDescription>Claude wants to use {toolLabel(item.toolName)}.</ItemDescription>
        </ItemContent>
      </ItemHeader>
      <div className="flex min-w-0 flex-col gap-2">
        <What item={item} />
      </div>
      <ItemFooter>
        {pending && error ? (
          <p role="alert" className="min-w-0 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {pending ? (
          <ItemActions className="ms-auto">
            <Button
              variant="outline"
              size="sm"
              disabled={sent !== null}
              onClick={() => answer("deny")}
            >
              Deny
            </Button>
            <Button size="sm" disabled={sent !== null} onClick={() => answer("allow")}>
              Allow
            </Button>
          </ItemActions>
        ) : (
          <Badge
            className={
              item.status === "allowed"
                ? "ms-auto bg-status-success-soft text-status-success"
                : "ms-auto bg-status-danger-soft text-status-danger"
            }
          >
            {item.status === "allowed" ? "Allowed" : "Denied"}
          </Badge>
        )}
      </ItemFooter>
    </Item>
  );
}
