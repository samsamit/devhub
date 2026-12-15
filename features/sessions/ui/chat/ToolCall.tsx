// A tool call: one summary line (verb + target) that expands to its detail,
// specialised per Claude Code tool, with a JSON fallback for the rest.

import {
  Badge,
  Button,
  CodeBlock,
  CodeBlockContent,
  CodeBlockHeader,
  CodeBlockTitle,
  DiffView,
  Trace,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@dev-hub/core/ui";
import { useToolViews } from "@dev-hub/core/client";
import {
  BotIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  FileTextIcon,
  FolderSearchIcon,
  GlobeIcon,
  ListTodoIcon,
  PencilIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import type { ComponentType } from "react";
import type { ChatItem } from "../../chat.ts";
import { ExpandableLine } from "./ExpandableLine.tsx";
import {
  editStat,
  editsOf,
  isAgentTool,
  isEditTool,
  lineCount,
  str,
  todosOf,
  toolTarget,
  toolVerb,
  type Todo,
} from "./tool-input.ts";

type ToolItem = Extract<ChatItem, { kind: "tool" }>;

/** The name a dev-hub verb's tool has in a session (hub-tools.ts: `mcp__devhub__<a_b>`). */
const hubToolName = (verb: string) => `mcp__devhub__${verb.replaceAll(".", "_")}`;
type Input = Record<string, unknown>;

const icons: Record<string, LucideIcon> = {
  Read: FileTextIcon,
  Edit: PencilIcon,
  MultiEdit: PencilIcon,
  Write: PencilIcon,
  Bash: SquareTerminalIcon,
  Grep: SearchIcon,
  Glob: FolderSearchIcon,
  WebFetch: GlobeIcon,
  WebSearch: GlobeIcon,
  TodoWrite: ListTodoIcon,
  Task: BotIcon,
  Agent: BotIcon,
};

/** Monospace text in a small CodeBlock, wrapped and height-capped. */
export function Output({
  title,
  text,
  error = false,
}: {
  title?: string;
  text: string;
  error?: boolean;
}) {
  return (
    <CodeBlock size="sm" variant={error ? "destructive" : "default"}>
      {title ? (
        <CodeBlockHeader>
          <CodeBlockTitle title={title}>{title}</CodeBlockTitle>
        </CodeBlockHeader>
      ) : null}
      <CodeBlockContent wrap className="max-h-64">
        {text}
      </CodeBlockContent>
    </CodeBlock>
  );
}

function Result({ item, title = "Result" }: { item: ToolItem; title?: string }) {
  if (item.result === null) return null;
  const empty = item.result.trim() === "";
  return (
    <Output
      title={item.status === "error" ? "Error" : title}
      text={empty ? "(no output)" : item.result}
      error={item.status === "error"}
    />
  );
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

export function Edits({ name, input }: { name: string; input: Input }) {
  const path = str(input, "file_path");
  return (
    <>
      {editsOf(name, input).map((e, i) => (
        <DiffView
          key={i}
          oldText={e.oldText}
          newText={e.newText}
          title={i === 0 ? path : undefined}
        />
      ))}
    </>
  );
}

const todoIcons: Record<Todo["status"], [LucideIcon, string]> = {
  completed: [CircleCheckIcon, "Done"],
  in_progress: [CircleDotIcon, "In progress"],
  pending: [CircleIcon, "To do"],
};

function TodoList({ input }: { input: Input }) {
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Todos">
      {todosOf(input).map((todo, i) => {
        const [Icon, label] = todoIcons[todo.status];
        return (
          <li key={i} className="flex min-w-0 items-start gap-2 text-sm">
            <Icon
              aria-label={label}
              className={
                todo.status === "completed"
                  ? "mt-0.5 size-4 shrink-0 text-status-success"
                  : todo.status === "in_progress"
                    ? "mt-0.5 size-4 shrink-0 text-status-info"
                    : "mt-0.5 size-4 shrink-0 text-muted-foreground"
              }
            />
            <span
              className={
                todo.status === "completed"
                  ? "text-muted-foreground line-through"
                  : todo.status === "in_progress"
                    ? "font-medium text-foreground"
                    : "text-foreground"
              }
            >
              {todo.content}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Detail({ item }: { item: ToolItem }) {
  const { name, input } = item;
  if (isEditTool(name)) {
    return (
      <>
        <Edits name={name} input={input} />
        {item.status === "error" ? <Result item={item} /> : null}
      </>
    );
  }
  switch (name) {
    case "Read":
      return <Result item={item} title={str(input, "file_path")} />;
    case "Bash":
      return (
        <>
          <Output title="Command" text={str(input, "command")} />
          <Result item={item} title="Output" />
        </>
      );
    case "Grep":
    case "Glob":
      return (
        <>
          <p className="text-xs">
            Pattern <code className="font-mono text-foreground">{str(input, "pattern")}</code>
            {str(input, "glob") ? (
              <>
                {" "}
                in files <code className="font-mono text-foreground">{str(input, "glob")}</code>
              </>
            ) : null}
          </p>
          <Result item={item} title="Matches" />
        </>
      );
    case "TodoWrite":
      return <TodoList input={input} />;
    case "WebFetch":
      return (
        <>
          {str(input, "prompt") ? <p className="text-xs">{str(input, "prompt")}</p> : null}
          <Result item={item} />
        </>
      );
    case "WebSearch":
      return <Result item={item} title="Results" />;
    case "Task":
    case "Agent":
      return (
        <>
          <Output title="Prompt" text={str(input, "prompt")} />
          <Result item={item} />
        </>
      );
    default:
      return (
        <>
          <Output title="Input" text={json(input)} />
          <Result item={item} />
        </>
      );
  }
}

/** The trailing count on the line: a diff stat, matches, todos. */
function describe(item: ToolItem): string | null {
  if (isEditTool(item.name)) {
    const { added, removed } = editStat(editsOf(item.name, item.input));
    return `+${added} −${removed}`;
  }
  if ((item.name === "Grep" || item.name === "Glob") && item.status === "done") {
    const n = lineCount(item.result);
    return `${n} ${n === 1 ? "match" : "matches"}`;
  }
  return null;
}

/**
 * What a subagent's row shows beside Open, for its subsession `id` (named
 * `name`): e.g. its state and a Stop action. A module-level component, kept stable.
 */
export type SubsessionControls = ComponentType<{ id: string; name: string }>;

/**
 * What a running subagent is doing, for its subsession `id`: one line under
 * its row, or nothing. A module-level component, kept stable.
 */
export type SubsessionProgress = ComponentType<{ id: string }>;

export function ToolCall({
  item,
  onOpenSubsession,
  Controls,
  Progress,
}: {
  item: ToolItem;
  onOpenSubsession: (subsessionId: string) => void;
  Controls?: SubsessionControls;
  Progress?: SubsessionProgress;
}) {
  const Icon = icons[item.name] ?? WrenchIcon;
  const verb = toolVerb(item.name, item.status);
  const target = toolTarget(item.name, item.input);
  const description = describe(item);
  const status =
    item.status === "running" ? "running" : item.status === "error" ? "error" : undefined;
  const title = target ? `${verb} ${target}` : verb;
  const agent = isAgentTool(item.name);
  const subagentType = agent ? str(item.input, "subagent_type") : "";

  const line = (
    <TraceLine status={status}>
      <TraceIcon>
        <Icon />
      </TraceIcon>
      <TraceTitle title={title}>
        {verb}
        {target ? (
          <span className={agent ? "text-foreground" : "font-mono text-xs"}> {target}</span>
        ) : null}
      </TraceTitle>
      {description ? <TraceDescription>{description}</TraceDescription> : null}
    </TraceLine>
  );

  const views = useToolViews();
  const verbView = [...views].find(([verb]) => item.name === hubToolName(verb))?.[1];

  const collapsible = (
    <ExpandableLine
      line={line}
      defaultOpen={item.name === "TodoWrite"}
      // A subagent's title keeps room: on a narrow pane its controls wrap below it.
      className={agent ? "min-w-48 flex-1" : "flex-1"}
      contentClassName="flex flex-col gap-2"
    >
      <Detail item={item} />
    </ExpandableLine>
  );

  if (verbView) {
    const View = verbView;
    return (
      <Trace>
        {collapsible}
        <View input={item.input} result={item.result} status={item.status} />
      </Trace>
    );
  }
  if (!agent) return <Trace>{collapsible}</Trace>;
  return (
    <Trace>
      <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
        {collapsible}
        <div className="flex shrink-0 items-center gap-2">
          {subagentType ? <Badge variant="secondary">{subagentType}</Badge> : null}
          {Controls && item.subsessionId ? (
            <Controls id={item.subsessionId} name={target || "subagent"} />
          ) : null}
          <Button
            size="xs"
            variant="outline"
            disabled={!item.subsessionId}
            onClick={() => item.subsessionId && onOpenSubsession(item.subsessionId)}
            aria-label={`Open subagent: ${target}`}
          >
            Open
          </Button>
        </div>
      </div>
      {Progress && item.subsessionId ? <Progress id={item.subsessionId} /> : null}
    </Trace>
  );
}
