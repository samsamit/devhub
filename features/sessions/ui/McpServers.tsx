// The MCP servers Claude Code sees (docs/specs/mcp-servers.md 4): Settings →
// MCP servers is the user-wide list, Project settings → MCP servers one
// project's, with a switch per server. Both are this one list. dev-hub asks
// Claude Code only when a list is opened without one, on Refresh and after a
// change; the person's own changes are verbs (P4).

import {
  errorText,
  type ProjectSettingsPartProps,
  type SettingsPageProps,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  ActionsMenu,
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  NativeSelect,
  NativeSelectOption,
  Skeleton,
  Spinner,
  Switch,
} from "@dev-hub/core/ui";
import { PlugIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import type { McpServerRow } from "../mcp/rows.ts";
import { AddServer, RemoveDialog } from "./McpAdd.tsx";
import {
  offersSignIn,
  SignInButton,
  SignInNotes,
  SignOutDialog,
  useMcpSignIn,
} from "./McpSignIn.tsx";
import { loadMcp, reconnectMcp, removeMcp, setMcpEnabled, useMcpList } from "./mcp-data.ts";
import {
  canReconnect,
  pickerProviders,
  scopeWord,
  shownProvider,
  STATUS_TONE,
  STATUS_WORD,
} from "./mcp-view.ts";
import { useAllProviders, useNow, useProvidersLoad } from "./providers-data.ts";
import { agoText } from "./providers-view.ts";

/** The user-wide page in Settings. */
export const MCP_SETTINGS = "sessions.mcp";
/** The part in a project's settings. */
export const MCP_PART = "sessions.mcp";

export const MCP_KEYWORDS = ["mcp", "servers", "tools", "connectors", "sign in", "oauth", "stdio"];

export function McpServersSettings(_props: SettingsPageProps) {
  return <McpServers projectId={null} />;
}

export function ProjectMcpServers({ project }: ProjectSettingsPartProps) {
  return <McpServers projectId={project} />;
}

const NOTE_USER = "Turn a server off per project in Project settings → MCP servers.";
const NOTE_PROJECT =
  "Changes reach this project's running sessions at once; servers added or removed elsewhere reach new sessions.";

function McpServers({ projectId }: { projectId: string | null }) {
  useProvidersLoad();
  const providers = useAllProviders();
  const [chosen, setChosen] = useState<string>();
  const provider = shownProvider(providers, chosen);
  const offered = pickerProviders(providers);
  const { list, load } = useMcpList(provider?.id, projectId);
  const now = useNow();
  const [refreshing, setRefreshing] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** The server being switched or reconnected: every switch waits for it. */
  const [working, setWorking] = useState<string | null>(null);
  const refresh = async () => {
    if (!provider) return;
    setRefreshing(true);
    setProblem(undefined);
    try {
      await loadMcp(provider.id, projectId, true);
    } catch (error) {
      setProblem(errorText(error));
    }
    setRefreshing(false);
  };
  const body = () => {
    if (!provider || (!list && load.state !== "error")) {
      return (
        <div role="status" className="flex flex-col gap-2" aria-label="Reading the MCP servers">
          <p className="text-xs text-muted-foreground">
            Asking Claude Code (this starts your servers, up to 10 s)…
          </p>
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      );
    }
    if (!list) {
      return (
        <Alert variant="destructive">
          <AlertTitle>Couldn't read the MCP servers</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{load.state === "error" ? load.message : ""}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              <RefreshCwIcon />
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      );
    }
    if (list.servers.length === 0) {
      return (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No MCP servers</EmptyTitle>
            <EmptyDescription>
              Add one with <code className="font-mono">claude mcp add</code> in a terminal, then
              Refresh.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      );
    }
    return (
      <ul aria-label="MCP servers" className="flex flex-col divide-y rounded-lg border">
        {list.servers.map((server) => (
          <Row
            key={`${server.scope}:${server.name}`}
            server={server}
            providerId={provider.id}
            projectId={projectId}
            folder={provider.directory}
            signInAvailable={list.signInAvailable}
            switchable={projectId !== null}
            locked={working !== null}
            begin={() => setWorking(server.name)}
            end={() => setWorking(null)}
            on={(enabled) => setMcpEnabled(provider.id, projectId!, server.name, enabled)}
            reconnect={() => reconnectMcp(provider.id, projectId, server.name)}
          />
        ))}
      </ul>
    );
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{projectId ? NOTE_PROJECT : NOTE_USER}</p>
      <div className="flex flex-wrap items-center gap-2">
        {offered ? (
          <NativeSelect
            size="sm"
            aria-label="Provider"
            value={provider?.id}
            onChange={(e) => setChosen(e.target.value)}
          >
            {offered.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : null}
        <span className="text-xs text-muted-foreground">
          {list ? `Checked ${agoText(list.checkedAt, now)}` : "Not checked yet"}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {provider ? (
            <AddServer
              key={`${provider.id}:${projectId ?? ""}`}
              providerId={provider.id}
              projectId={projectId}
            />
          ) : null}
          <Button
            variant="outline"
            size="sm"
            disabled={!provider || refreshing}
            onClick={() => void refresh()}
          >
            {refreshing ? <Spinner /> : <RefreshCwIcon />}
            Refresh
          </Button>
        </div>
      </div>
      {problem && list ? (
        <p role="alert" className="text-sm text-status-danger">
          {problem}
        </p>
      ) : null}
      {body()}
    </div>
  );
}

function Row({
  server,
  providerId,
  projectId,
  folder,
  signInAvailable,
  switchable,
  locked,
  begin,
  end,
  on,
  reconnect,
}: {
  server: McpServerRow;
  providerId: string;
  projectId: string | null;
  folder: string | null;
  signInAvailable: boolean;
  switchable: boolean;
  /** Another server is being changed: no switch moves meanwhile. */
  locked: boolean;
  begin: () => void;
  end: () => void;
  on: (enabled: boolean) => Promise<void>;
  reconnect: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [signingOut, setSigningOut] = useState(false);
  const [removing, setRemoving] = useState(false);
  /** The user-wide page lists project servers too, but removes only the user's own. */
  const removable = projectId !== null || server.removable === "user" ? server.removable : null;
  const canSignOut = server.status === "connected" && server.signIn !== null && signInAvailable;
  const signIn = useMcpSignIn(server, providerId, projectId);
  /** A sign-in waits for the person: the row's other actions wait too. */
  const held = locked || server.flow?.state === "waiting";
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    begin();
    try {
      await action();
    } catch (error) {
      setProblem(`${server.name}: ${errorText(error)}`);
    }
    end();
    setBusy(false);
  };
  return (
    <li className="flex items-start gap-3 p-3">
      <PlugIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium" title={server.name}>
            {server.name}
          </span>
          <Badge variant="outline">{scopeWord(server.scope)}</Badge>
          <Badge className={STATUS_TONE[server.status]}>{STATUS_WORD[server.status]}</Badge>
          {server.toolCount > 0 ? (
            <span className="text-xs text-muted-foreground">
              {server.toolCount} tool{server.toolCount === 1 ? "" : "s"}
            </span>
          ) : null}
        </div>
        {server.target ? (
          <span className="truncate font-mono text-xs text-muted-foreground" title={server.target}>
            {server.target}
          </span>
        ) : null}
        {server.error ? (
          <p className="text-xs break-words text-status-danger">{server.error}</p>
        ) : null}
        {problem ? (
          <p role="alert" className="text-xs break-words text-status-danger">
            {problem}
          </p>
        ) : null}
        <SignInNotes
          server={server}
          state={signIn}
          folder={folder}
          signInAvailable={signInAvailable}
        />
      </div>
      {offersSignIn(server, signInAvailable) ? (
        <SignInButton server={server} state={signIn} locked={held} />
      ) : null}
      {canReconnect(server) ? (
        <Button
          variant="outline"
          size="sm"
          disabled={busy || held}
          aria-label={`Reconnect ${server.name}`}
          onClick={() => void run(reconnect)}
        >
          {busy ? <Spinner /> : <RefreshCwIcon />}
          Reconnect
        </Button>
      ) : null}
      {switchable ? (
        <div className="flex items-center gap-2">
          {busy ? <Spinner aria-label={`Switching ${server.name}`} /> : null}
          <Switch
            aria-label={`Use ${server.name} in this project`}
            checked={server.status !== "disabled"}
            disabled={held || busy}
            onCheckedChange={(enabled) => void run(() => on(enabled))}
          />
        </div>
      ) : null}
      {canSignOut || removable ? (
        <>
          <ActionsMenu
            label={`More for ${server.name}`}
            actions={() => [
              ...(canSignOut
                ? [
                    {
                      type: "item" as const,
                      label: "Sign out",
                      afterClose: true,
                      onSelect: () => setSigningOut(true),
                    },
                  ]
                : []),
              ...(removable
                ? [
                    {
                      type: "item" as const,
                      label: "Remove",
                      destructive: true,
                      afterClose: true,
                      onSelect: () => setRemoving(true),
                    },
                  ]
                : []),
            ]}
          />
          {canSignOut ? (
            <SignOutDialog
              server={server}
              state={signIn}
              open={signingOut}
              onOpenChange={setSigningOut}
            />
          ) : null}
          {removable ? (
            <RemoveDialog
              name={server.name}
              scope={removable}
              open={removing}
              onOpenChange={setRemoving}
              onConfirm={() =>
                void run(() => removeMcp(providerId, projectId, removable, server.name))
              }
            />
          ) : null}
        </>
      ) : null}
    </li>
  );
}
