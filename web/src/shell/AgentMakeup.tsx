// The `hub.agent` view ("what is this agent"): one dev-hub agent's make-up,
// read-only, from `hub.agentMakeup`: its system prompt as named parts in
// order, the dev-hub tools it gets now (each with the description and
// parameters it reads), the built-in tools it keeps, its model and effort.
// Nothing is edited here: tools change with the switches in Settings, prompts
// with the agent's own notes or files. The shell names no feature or agent.

import {
  callVerb,
  errorText,
  listenToHub,
  type AgentListing,
  type AgentMakeup,
  type AgentTool,
  type PromptPart,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Skeleton,
  Spinner,
} from "@dev-hub/core/ui";
import { ChevronRightIcon, RotateCwIcon } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; entry: AgentListing | undefined; makeup: AgentMakeup; at: Date };

/**
 * Reads the make-up, and again when the agent's switches or the running
 * features change. Other changes (its notes, its file, its chat's model) send
 * no event the shell can name: the page says when it was read, and Refresh
 * reads it again.
 */
function useMakeup(agent: string) {
  const [state, setState] = useState<State>({ status: "loading" });
  // A quiet read keeps the page up while it runs; the Refresh button shows it.
  const [refreshing, setRefreshing] = useState(false);
  const reads = useRef(0);
  const load = useCallback(
    (quiet = false) => {
      const asked = ++reads.current;
      if (quiet) setRefreshing(true);
      else setState({ status: "loading" });
      Promise.all([
        callVerb<{ agents: AgentListing[] }>("hub.agents", {}),
        callVerb<{ makeup: AgentMakeup }>("hub.agentMakeup", { agent }),
      ])
        .then(
          // Only the latest read counts: an older answer may land after a newer one.
          ([{ agents }, { makeup }]) => {
            if (asked !== reads.current) return;
            const entry = agents.find((a) => a.key === agent);
            setState({ status: "ready", entry, makeup, at: new Date() });
          },
          (error: unknown) =>
            asked === reads.current && setState({ status: "error", message: errorText(error) }),
        )
        .finally(() => asked === reads.current && setRefreshing(false));
    },
    [agent],
  );
  useEffect(() => load(), [load]);
  useEffect(
    () =>
      listenToHub({
        onEvent: (event) => {
          const switched =
            event.type === "hub.agentToolsChanged" &&
            (event.agent as { agent?: string } | undefined)?.agent === agent;
          if (switched || event.type === "hub.features") load(true);
        },
        onReconnect: () => load(true),
      }),
    [agent, load],
  );
  return { state, load, refreshing };
}

export function AgentMakeupView({ params }: { params: Record<string, string> }) {
  const { state, load, refreshing } = useMakeup(params.agent ?? "");
  return (
    <div className="@container h-full overflow-y-auto">
      <div className="mx-auto flex max-w-content flex-col gap-6 p-4 @lg:p-6">
        {state.status === "loading" && (
          <div className="flex flex-col gap-3" aria-label="Loading the agent">
            <Skeleton className="h-5 w-64" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
        {state.status === "error" && (
          <Alert variant="destructive">
            <AlertTitle>Can't show this agent</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2">
              <span>{state.message}</span>
              <Button variant="outline" size="sm" onClick={() => load()}>
                <RotateCwIcon />
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {state.status === "ready" && (
          <Makeup
            entry={state.entry}
            makeup={state.makeup}
            at={state.at}
            refreshing={refreshing}
            refresh={() => load(true)}
          />
        )}
      </div>
    </div>
  );
}

function Makeup({
  entry,
  makeup,
  at,
  refreshing,
  refresh,
}: {
  entry: AgentListing | undefined;
  makeup: AgentMakeup;
  at: Date;
  refreshing: boolean;
  refresh: () => void;
}) {
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">
          {entry?.description ?? "A dev-hub agent."} This page shows what it is told and what it can
          do, as read at <time dateTime={at.toISOString()}>{at.toLocaleTimeString()}</time>. It
          changes nothing: tools follow the switches in Settings, under Agents.
        </p>
        <Button variant="outline" size="sm" disabled={refreshing} onClick={refresh}>
          {refreshing ? <Spinner /> : <RotateCwIcon />}
          Refresh
        </Button>
      </div>
      <dl className="flex flex-col gap-1 text-sm">
        <div className="flex gap-2">
          <dt className="w-14 shrink-0 text-muted-foreground">Model</dt>
          <dd>{makeup.model ?? "Your Claude Code default"}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-14 shrink-0 text-muted-foreground">Effort</dt>
          <dd>{makeup.effort ?? "The model's default"}</dd>
        </div>
      </dl>
      {makeup.notes.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-xs text-muted-foreground">
          {makeup.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <Prompt prompt={makeup.prompt} />
      {makeup.firstMessage.length > 0 && <FirstMessage parts={makeup.firstMessage} />}
      <Tools makeup={makeup} />
    </>
  );
}

function Section({ title, line, children }: { title: string; line: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <div>
        <h3 id={id} className="text-sm font-medium">
          {title}
        </h3>
        <p className="text-xs text-muted-foreground">{line}</p>
      </div>
      {children}
    </section>
  );
}

/** A row that opens: a chevron, what the row is, and its details below. */
function Opens({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="group h-auto min-h-8 w-full justify-start gap-2 px-1.5 py-1 text-sm font-normal"
        >
          <ChevronRightIcon className="text-muted-foreground transition-transform group-aria-expanded:rotate-90" />
          {head}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-1 pb-3 pl-7">{children}</CollapsibleContent>
    </Collapsible>
  );
}

const lineCount = (text: string) => text.split("\n").length;

function Prompt({ prompt }: { prompt: AgentMakeup["prompt"] }) {
  const line =
    prompt.mode === "replace"
      ? "These parts are its whole system prompt: they replace Claude Code's own."
      : "In order: Claude Code's own system prompt first, then the parts dev-hub adds to it.";
  return (
    <Section title="System prompt" line={line}>
      <Parts parts={prompt.parts} />
    </Section>
  );
}

/** What dev-hub writes into the message that starts the agent: shown apart from its system prompt. */
function FirstMessage({ parts }: { parts: PromptPart[] }) {
  return (
    <Section
      title="First message"
      line="What dev-hub writes into the message that starts it, in order. It arrives as a message, not in the system prompt."
    >
      <Parts parts={parts} />
    </Section>
  );
}

function Parts({ parts }: { parts: PromptPart[] }) {
  return (
    <ol className="flex flex-col">
      {parts.map((part, i) => (
        <li key={`${i}-${part.title}`}>
          <Part part={part} index={i + 1} />
        </li>
      ))}
    </ol>
  );
}

function Part({ part, index }: { part: PromptPart; index: number }) {
  const number = <span className="w-4 shrink-0 text-muted-foreground tabular-nums">{index}.</span>;
  const { text } = part;
  if (text === null) {
    // No fixed text to show (Claude Code's own, or written anew each time): a plain row
    // that says why, with nothing to open.
    return (
      <div className="flex min-h-8 flex-wrap items-baseline gap-x-2 py-1 pr-1.5 pl-7 text-sm">
        {number}
        <span className="font-medium">{part.title}</span>
        <span className="min-w-0 basis-48 grow text-xs text-muted-foreground">
          {part.source ?? "No text to show"}
        </span>
      </div>
    );
  }
  const lines = lineCount(text);
  return (
    <Opens
      head={
        <>
          {number}
          <span className="shrink-0 font-medium">{part.title}</span>
          <span
            className="min-w-0 flex-1 truncate text-start text-xs text-muted-foreground"
            title={part.source ?? undefined}
          >
            {part.source}
          </span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {lines} {lines === 1 ? "line" : "lines"}
          </span>
        </>
      }
    >
      <CodeBlock size="sm">
        <CodeBlockHeader>
          <CodeBlockTitle title={part.source ?? undefined}>
            {part.source ?? part.title}
          </CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton value={text} aria-label={`Copy ${part.title}`} />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent wrap className="max-h-96">
          {text}
        </CodeBlockContent>
      </CodeBlock>
    </Opens>
  );
}

const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
/** A group's name for people: core's own verbs are dev-hub's (as the switches name them). */
const groupName = (feature: string) => (feature === "hub" ? "dev-hub" : capital(feature));
const featureOf = (tool: AgentTool) => tool.verb.slice(0, tool.verb.indexOf("."));

function Tools({ makeup }: { makeup: AgentMakeup }) {
  const { tools, builtIn } = makeup;
  const groups = new Map<string, AgentTool[]>();
  for (const tool of tools)
    groups.set(featureOf(tool), [...(groups.get(featureOf(tool)) ?? []), tool]);
  return (
    <Section
      title="Tools"
      line="The built-in tools it keeps and the dev-hub tools it can call now. It never gets approve verbs or verbs that are yours alone."
    >
      <div className="flex flex-col gap-1 text-sm">
        <h4 className="text-xs font-medium text-muted-foreground">Claude Code's built-in tools</h4>
        <BuiltIn builtIn={builtIn} />
      </div>
      <div className="flex flex-col gap-3 pt-2">
        <h4 className="text-xs font-medium text-muted-foreground">
          dev-hub tools ({tools.length})
        </h4>
        {tools.length === 0 && (
          <p className="text-sm text-muted-foreground">
            None: every switch is off, or no feature that runs has tools for it.
          </p>
        )}
        {[...groups].map(([feature, list]) => (
          <div key={feature} role="group" aria-label={`${groupName(feature)} tools`}>
            <p className="px-1.5 text-xs text-muted-foreground">
              {groupName(feature)} ({list.length})
            </p>
            <ul className="flex flex-col">
              {list.map((tool) => (
                <li key={tool.name}>
                  <Tool tool={tool} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  );
}

function BuiltIn({ builtIn }: { builtIn: AgentMakeup["builtIn"] }) {
  const except =
    builtIn.except.length > 0 ? (
      <p className="text-xs text-muted-foreground">Taken away: {builtIn.except.join(", ")}</p>
    ) : null;
  if (builtIn.only === null) {
    return (
      <>
        <p>All of them (Read, Edit, Bash and the rest), under its session's permission mode.</p>
        {except}
      </>
    );
  }
  if (builtIn.only.length === 0) return <p>None: it works through dev-hub's tools alone.</p>;
  return (
    <>
      <ul className="flex flex-wrap gap-1.5" aria-label="Built-in tools it keeps">
        {builtIn.only.map((name) => (
          <li key={name}>
            <Badge variant="outline" className="font-mono">
              {name}
            </Badge>
          </li>
        ))}
      </ul>
      {except}
    </>
  );
}

type Schema = {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
};

/** A parameter's type in a few words, from its JSON Schema. */
export function typeText(schema: Schema): string {
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.anyOf) return schema.anyOf.map(typeText).join(" | ");
  if (schema.type === "array") return `${schema.items ? typeText(schema.items) : "any"}[]`;
  return Array.isArray(schema.type) ? schema.type.join(" | ") : (schema.type ?? "any");
}

function Tool({ tool }: { tool: AgentTool }) {
  const schema = tool.parameters as Schema;
  const fields = Object.entries(schema.properties ?? {});
  const required = new Set(schema.required ?? []);
  return (
    <Opens
      head={
        <>
          <span className="min-w-0 flex-1 truncate text-start font-mono text-xs" title={tool.verb}>
            {tool.verb}
          </span>
          {tool.bound.length > 0 && (
            <Badge variant="outline" className="shrink-0">
              bound
            </Badge>
          )}
          <Badge variant={tool.risk === "write" ? "secondary" : "outline"} className="shrink-0">
            {tool.risk}
          </Badge>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-sm">
        <p className="wrap-break-word whitespace-pre-wrap">{tool.description}</p>
        <p className="text-xs text-muted-foreground">
          It calls this as <span className="font-mono wrap-anywhere">{tool.name}</span>.
        </p>
        {tool.bound.length > 0 && (
          <p className="text-xs text-muted-foreground">
            dev-hub fills in <span className="font-mono">{tool.bound.join(", ")}</span>; the agent
            never sees or sets them.
          </p>
        )}
        {fields.length === 0 ? (
          <p className="text-xs text-muted-foreground">It takes no parameters.</p>
        ) : (
          <dl className="flex flex-col gap-1.5" aria-label={`Parameters of ${tool.verb}`}>
            {fields.map(([name, field]) => (
              <div key={name} className="flex flex-col">
                <dt className="flex flex-wrap items-baseline gap-x-2 text-xs">
                  <span className="font-mono font-medium">{name}</span>
                  <span className="font-mono text-muted-foreground wrap-anywhere">
                    {typeText(field)}
                  </span>
                  <span className="text-muted-foreground">
                    {required.has(name) ? "required" : "optional"}
                  </span>
                </dt>
                {field.description && (
                  <dd className="text-xs text-muted-foreground">{field.description}</dd>
                )}
              </div>
            ))}
          </dl>
        )}
      </div>
    </Opens>
  );
}
