// Settings' Agents page (P4 as amended): one dev-hub agent at a time (the
// agents the running features create, from `hub.agents`, grouped by where
// they come from; subagents a session runs are named as left out), with a Read and a
// Write switch per feature. A switch applies from the agent's next turn; one
// that differs from the agent's defaults is marked, and "Reset to defaults"
// puts every one back. The shell names no feature or agent: both come from
// the verbs.

import {
  agentToolsStore,
  callVerb,
  listenToHub,
  loadAgentTools,
  openAgentMakeup,
  useAgentTools,
  type AgentListing,
  type AgentTools,
  type FeatureTools,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Field,
  FieldDescription,
  FieldLabel,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Switch,
} from "@dev-hub/core/ui";
import { RotateCcwIcon, RotateCwIcon, ScanSearchIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; agents: AgentListing[] };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** The agents by group, each group where its first agent is. */
function byGroup(agents: readonly AgentListing[]): [string, AgentListing[]][] {
  const groups = new Map<string, AgentListing[]>();
  for (const a of agents) groups.set(a.group, [...(groups.get(a.group) ?? []), a]);
  return [...groups];
}

/** What the page leaves out on purpose, and where those agents are managed. */
const LEFT_OUT =
  "Subagents in .claude/agents (a project's or your own) aren't listed: they use the tools " +
  "of the session that runs them. Manage them as Claude Code files in those folders.";

function Failed({ heading, text, retry }: { heading: string; text: string; retry: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{heading}</AlertTitle>
      <AlertDescription>
        <p>{text}</p>
        <Button variant="outline" size="sm" onClick={retry}>
          <RotateCwIcon />
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** `onShow` runs when the user opens an agent's make-up page: Settings closes for it. */
export function AgentsSettings({ onShow }: { onShow?: () => void } = {}) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [chosen, setChosen] = useState<string | null>(null);
  const reads = useRef(0);
  const load = useCallback((quiet = false) => {
    const asked = ++reads.current;
    if (!quiet) setState({ status: "loading" });
    callVerb<{ agents: AgentListing[] }>("hub.agents", {}).then(
      // Only the latest read counts: an older answer may land after a newer one.
      ({ agents }) => asked === reads.current && setState({ status: "ready", agents }),
      (error: unknown) => !quiet && setState({ status: "error", message: message(error) }),
    );
  }, []);
  useEffect(() => load(), [load]);
  // A feature switched on or off adds or drops its agents, without the skeleton.
  useEffect(() => listenToHub({ onEvent: (e) => e.type === "hub.features" && load(true) }), [load]);

  if (state.status === "loading") {
    return <Skeleton className="h-24" aria-label="Loading agents" />;
  }
  if (state.status === "error") {
    return <Failed heading="Can't load the agents" text={state.message} retry={() => load()} />;
  }
  const { agents } = state;
  if (agents.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No agents to switch</EmptyTitle>
          <EmptyDescription>
            Agents show here once a feature that creates them runs. Turn one on under Features.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const agent = agents.find((a) => a.key === chosen) ?? agents[0]!;
  return (
    <div className="flex flex-col gap-4">
      <Field className="gap-1.5">
        <FieldLabel htmlFor="settings-agent">Agent</FieldLabel>
        <Select value={agent.key} onValueChange={setChosen}>
          <SelectTrigger id="settings-agent" className="w-full @md:w-96">
            {/* With its group: two projects' personal libraries may hold agents of one name. */}
            <SelectValue>
              <span className="truncate">{agent.title}</span>
              <span className="truncate text-muted-foreground">{agent.group}</span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {byGroup(agents).map(([group, members]) => (
              <SelectGroup key={group}>
                <SelectLabel>{group}</SelectLabel>
                {members.map((a) => (
                  <SelectItem key={a.key} value={a.key}>
                    {a.title}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>{LEFT_OUT}</FieldDescription>
        <p className="line-clamp-2 text-sm text-muted-foreground" title={agent.description}>
          {agent.description}
        </p>
        {/* Beside the switches: the page that shows what they add up to. It opens on the
            right, so the view in the center stays, and Settings gets out of its way. */}
        {agent.hasMakeup && (
          // In a wrapper: a Field stretches its own children to its width.
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                openAgentMakeup(agent.key, "right");
                onShow?.();
              }}
            >
              <ScanSearchIcon />
              See its prompt and tools
            </Button>
          </div>
        )}
      </Field>
      <AgentSwitches key={agent.key} agent={agent} />
    </div>
  );
}

function AgentSwitches({ agent }: { agent: AgentListing }) {
  const tools = useAgentTools(agent.key);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setLoadError(null);
    loadAgentTools(agent.key).catch((error: unknown) => setLoadError(message(error)));
  }, [agent.key]);
  useEffect(load, [load]);

  if (loadError && !tools) {
    return <Failed heading="Can't load the switches" text={loadError} retry={load} />;
  }
  if (!tools) return <Skeleton className="h-40" aria-label="Loading switches" />;

  const set = async (
    changes: { feature: string; risk: "read" | "write"; on: boolean | null }[],
  ) => {
    setBusy(true);
    setFailed(null);
    try {
      for (const change of changes) {
        const out = await callVerb<{ agent: AgentTools }>("hub.setAgentTool", {
          agent: agent.key,
          ...change,
        });
        // The answer is the item its event carries: shown at once, with or without the socket.
        agentToolsStore.dispatch({ type: "hub.agentToolsChanged", agent: out.agent });
        agentToolsStore.flush();
      }
    } catch (error) {
      setFailed(message(error));
    } finally {
      setBusy(false);
    }
  };
  const changed = tools.features.flatMap((f) =>
    (["read", "write"] as const)
      .filter((risk) => isChanged(agent, f, risk))
      .map((risk) => ({ feature: f.feature, risk, on: null })),
  );

  return (
    <section aria-label={`${agent.title}'s tools (${agent.group})`} className="flex flex-col gap-3">
      {failed && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't switch it</AlertTitle>
          <AlertDescription>{failed}</AlertDescription>
        </Alert>
      )}
      {tools.features.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No feature that runs has tools for this agent.
        </p>
      ) : (
        <div>
          <div role="table" aria-label="Tools by feature" className="flex flex-col gap-3">
            <div role="row" className="flex items-center gap-6 text-xs text-muted-foreground">
              <span role="columnheader" className="min-w-0 flex-1">
                Feature
              </span>
              <span role="columnheader" className="w-16">
                Read
              </span>
              <span role="columnheader" className="w-16">
                Write
              </span>
            </div>
            {tools.features.map((f) => (
              <FeatureRow
                key={f.feature}
                agent={agent}
                tools={f}
                disabled={busy}
                onChange={(risk, on) => void set([{ feature: f.feature, risk, on }])}
              />
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {defaultsText(agent)} Off applies at once; on, from the agent's next turn; a stopped
          session gets them when it resumes.
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || changed.length === 0}
          onClick={() => void set(changed)}
        >
          <RotateCcwIcon />
          Reset to defaults
        </Button>
      </div>
    </section>
  );
}

/** Whether a switch is on by default: read always; write for "all" and the features `writes` names. */
const onByDefault = (agent: AgentListing, feature: string, risk: "read" | "write") =>
  agent.defaults === "all" || risk === "read" || agent.writes.includes(feature);

/** Whether a switch differs from the agent's default. */
const isChanged = (agent: AgentListing, f: FeatureTools, risk: "read" | "write") =>
  f[risk] !== null && f[risk] !== onByDefault(agent, f.feature, risk);

function defaultsText(agent: AgentListing) {
  if (agent.defaults === "all") return "Default: every switch on.";
  if (agent.writes.length === 0) return "Default: read on, write off.";
  return `Default: read on; write off but for ${agent.writes.map(groupName).join(", ")}.`;
}

/** A group's name for people: core's own verbs are dev-hub's. */
const groupName = (feature: string) => (feature === "hub" ? "dev-hub" : title(feature));

function FeatureRow({
  agent,
  tools,
  disabled,
  onChange,
}: {
  agent: AgentListing;
  tools: FeatureTools;
  disabled: boolean;
  onChange: (risk: "read" | "write", on: boolean) => void;
}) {
  const name = groupName(tools.feature);
  const changed = isChanged(agent, tools, "read") || isChanged(agent, tools, "write");
  return (
    <div role="row" className="flex items-center gap-6">
      <div role="cell" className="flex min-w-0 flex-1 items-center gap-2">
        <span className="truncate text-sm font-medium" title={name}>
          {name}
        </span>
        {changed && (
          <Badge variant="outline" className="bg-status-info-soft text-status-info">
            changed
          </Badge>
        )}
      </div>
      <SwitchCell
        label={`${name} read`}
        value={tools.read}
        disabled={disabled}
        onChange={(on) => onChange("read", on)}
      />
      <SwitchCell
        label={`${name} write`}
        value={tools.write}
        disabled={disabled}
        onChange={(on) => onChange("write", on)}
      />
    </div>
  );
}

function SwitchCell({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: boolean | null;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div role="cell" className="w-16">
      {value !== null ? (
        <Switch aria-label={label} checked={value} disabled={disabled} onCheckedChange={onChange} />
      ) : (
        <span className="text-xs text-muted-foreground" title="No such verbs">
          None
        </span>
      )}
    </div>
  );
}
