// The `session` view: one session or subsession, live, in either pane. A
// session gets the composer; a subagent shows its transcript with "Jump in",
// which turns the composer on in this same view: the message continues the
// same subsession, as its `continuation` says (resume or fork).
// Shown in the center, a session opens a subsession that starts in its tree in
// the right pane, if that pane is empty.

import {
  itemActionsFor,
  layoutStore,
  openView,
  useBadges,
  useItem,
  useItemActions,
  useItemState,
  type PaneId,
  MentionScopeProvider,
} from "@dev-hub/core/client";
import {
  ActionsMenu,
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Skeleton,
} from "@dev-hub/core/ui";
import {
  ArrowUpLeftIcon,
  CircleStopIcon,
  CornerDownRightIcon,
  GitBranchIcon,
  HistoryIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChatItem, SessionSummary } from "../chat.ts";
import { itemsInOrder, opensBeside } from "./apply.ts";
import { ChatTranscript, Composer, type ComposerFile, type ComposerImage } from "./chat/index.ts";
import { ProviderNote, SessionProviderLabel } from "./ProviderNote.tsx";
import { ProviderPicker } from "./ProviderPicker.tsx";
import { SessionBrief } from "./SessionBrief.tsx";
import { TokenUseButton } from "./TokenUse.tsx";
import { queuedUserIds } from "./composer.ts";
import {
  answer,
  configureSession,
  setPermissionMode,
  errorText,
  interruptSession,
  loadAttachment,
  loadCatalog,
  onSessionAppeared,
  projectNamesStore,
  retryTranscript,
  searchFiles,
  sendMessage,
  sessionsStore,
  stopSession,
  forgetStartError,
  startError,
  useJumpInRequested,
  useSessionsList,
  useTranscript,
} from "./data.ts";
import { GoneView } from "./GoneView.tsx";
import { runHubCommand, withHubCommands } from "./hub-commands.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { nextInCycle } from "./permission-mode.ts";
import { PermissionPicker } from "./PermissionPicker.tsx";
import { SubagentProgressLine } from "./progress.tsx";
import { StatusBadge, canStop, canStopSession, hasOwnQuery } from "./status.tsx";
import { ContextMeter } from "./visibility.tsx";
import { WaitingSubsessions } from "./WaitingSubsessions.tsx";

export function SessionView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const id = params.id ?? "";
  const session = useItem(sessionsStore, id);
  const { store, load } = useTranscript(id);
  const state = useItemState(store);
  const items = useMemo(() => itemsInOrder(state), [state]);
  // E.g. the permission mode picked for a new session couldn't be set.
  const [error, setError] = useState(() => startError(id));
  useEffect(() => forgetStartError(id), [id]);
  // "Jump in" turns the composer on for a subagent, per view and subsession.
  const [jumpedIn, setJumpedIn] = useState<string>();
  const jumpInRequested = useJumpInRequested(id);
  const list = useSessionsList();
  const working = session ? canStop(session.status) : false;
  const queued = useMemo(() => queuedUserIds(items, working), [items, working]);

  useEffect(() => {
    if (pane !== "center") return;
    return onSessionAppeared((started) => {
      const rightEmpty = layoutStore.getState().views.right === null;
      if (opensBeside(sessionsStore.getState(), started, id, rightEmpty)) {
        openView({ kind: "session", params: { id: started.id } }, "right");
      }
    });
  }, [id, pane]);

  const report = (e: unknown) => setError(errorText(e));
  const act = (run: () => Promise<unknown>) => {
    setError(undefined);
    run().catch(report);
  };

  // Deleted (here or elsewhere), or never in dev-hub: not an error to retry.
  const gone =
    !session &&
    list.state === "ready" &&
    (load.state === "ready" || (load.state === "error" && /no session/.test(load.message)));
  if (gone) {
    return (
      <GoneView
        pane={pane}
        title="This session was deleted"
        description="It's no longer in dev-hub. Claude Code keeps its own transcript, so it can still be resumed in a terminal."
      />
    );
  }
  if (load.state === "error" && items.length === 0) {
    return (
      <div className="p-4">
        <Alert variant="destructive">
          <AlertTitle>Couldn't load this session</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{load.message}</span>
            <Button variant="outline" size="sm" onClick={() => retryTranscript(id)}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  if (!session || (load.state === "loading" && items.length === 0)) {
    return (
      <div className="flex flex-col gap-3 p-4" aria-busy="true" aria-label="Loading session">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SessionInfo session={session} />
      <WaitingSubsessions id={id} pane={pane} />
      {/* Live mentions in the chat resolve files and keys in the session's own project. */}
      <MentionScopeProvider
        project={session.projectId}
        chat={{ kind: "session", id: session.id }}
        chatName={session.title}
      >
        <ChatTranscript
          items={items}
          className="min-h-0 flex-1"
          empty={
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">
              {session.parentId && session.kind === "session"
                ? "Write the first message. Claude gets the subagent's transcript with it."
                : "Write the first message."}
            </p>
          }
          onOpenSubsession={(sub) => openView({ kind: "session", params: { id: sub } }, "right")}
          // The cards show their own errors and re-enable on failure.
          onAnswerPermission={(requestId, decision) => answer(id, { requestId, decision })}
          onAnswerQuestion={(requestId, answers) =>
            answer(id, { requestId, decision: "allow", answers })
          }
          onDeclineQuestion={(requestId) => answer(id, { requestId, decision: "deny" })}
          loadAttachment={loadAttachment}
          queued={queued}
          subsessionTitle={SubsessionTitle}
          subsessionControls={SubagentControls}
          subsessionProgress={TranscriptProgress}
        />
      </MentionScopeProvider>
      <div className="mx-auto flex w-full max-w-content flex-col gap-2 px-4 pt-2 pb-4">
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {session.kind === "subagent" &&
        jumpedIn !== id &&
        !jumpInRequested &&
        !continued(session, items) ? (
          <JumpIn session={session} onJumpIn={() => setJumpedIn(id)} />
        ) : (
          <>
            {session.kind === "subagent" ? <ContinuationNote session={session} /> : null}
            <ProviderNote session={session} />
            <SessionComposer
              session={session}
              pane={pane}
              asking={items.some(isPendingRequest)}
              act={act}
            />
          </>
        )}
      </div>
    </div>
  );
}

/** A subsession's title, live, for the relay lines in its parent's transcript. */
function SubsessionTitle({ id }: { id: string }) {
  const title = useItem(sessionsStore, id, (s) => s?.title) ?? "a subagent";
  return <span title={title}>{title}</span>;
}

/** What a running subagent is doing, under its call in its parent's transcript. */
function TranscriptProgress({ id }: { id: string }) {
  return <SubagentProgressLine id={id} className="ps-6" />;
}

/**
 * A subagent's row in its parent's transcript: Stop while it works (only it
 * stops; the parent goes on), and its state once stopped or failed, live from
 * its own item in the store.
 */
export function SubagentControls({ id, name }: { id: string; name: string }) {
  const status = useItem(sessionsStore, id, (s) => s?.status);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string>();
  if (!status) return null;
  if (status === "stopped" || status === "error") return <StatusBadge status={status} />;
  if (!canStop(status)) return null;
  const stop = () => {
    setStopping(true);
    setError(undefined);
    stopSession(id)
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setStopping(false));
  };
  return (
    <>
      {error ? (
        <span role="alert" className="text-xs wrap-anywhere text-destructive">
          Couldn't stop: {error}
        </span>
      ) : null}
      <Button
        size="xs"
        variant="outline"
        disabled={stopping}
        onClick={stop}
        aria-label={`Stop subagent: ${name}`}
        title="Stop only this subagent; the session goes on"
      >
        <CircleStopIcon data-icon="inline-start" />
        Stop
      </Button>
    </>
  );
}

export function SessionInfo({ session }: { session: SessionSummary }) {
  useSessionsList(); // Project names, also when the sidebar isn't mounted (narrow screens).
  const project = useItem(projectNamesStore, session.projectId, (p) => p?.name);
  const badges = useBadges("session");
  // Other features' entries for this session (Link to ticket…): a "…" when there are any.
  const others = useItemActions("session");
  const hasActions = itemActionsFor(others, session.id, session).length > 0;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
      <StatusBadge status={session.status} />
      {session.kind === "subagent" ? (
        <Badge variant="outline">
          Subagent{session.agentType ? ` · ${session.agentType}` : ""}
        </Badge>
      ) : null}
      {project ? <span className="truncate">{project}</span> : null}
      <SessionProviderLabel session={session} />
      <TokenUseButton session={session} />
      {session.gitBranch ? (
        <span className="flex min-w-0 items-center gap-1" title={session.gitBranch}>
          <GitBranchIcon className="size-3 shrink-0" aria-hidden />
          <span className="truncate font-mono">{session.gitBranch}</span>
        </span>
      ) : null}
      {badges.map((ItemBadge, i) => (
        <ItemBadge key={i} id={session.id} passive={false} />
      ))}
      <SessionBrief session={session} />
      {session.parentId ? (
        <Button
          variant="ghost"
          size="xs"
          className="ms-auto text-muted-foreground"
          onClick={() => openView({ kind: "session", params: { id: session.parentId! } })}
        >
          <ArrowUpLeftIcon data-icon="inline-start" />
          {session.kind === "subagent" ? "Parent session" : "Original subagent"}
        </Button>
      ) : null}
      {hasActions ? (
        <span className={session.parentId ? "-my-1.5" : "-my-1.5 ms-auto"}>
          <ActionsMenu
            label="Session actions"
            actions={() => itemActionsFor(others, session.id, session).slice(1)}
          />
        </span>
      ) : null}
    </div>
  );
}

/** A subagent the user already wrote to: its composer stays on. */
const continued = (session: SessionSummary, items: readonly ChatItem[]) =>
  session.claudeSessionId !== null || items.slice(1).some((i) => i.kind === "user");

/** What writing to a subagent does, said before the user writes (chat.ts `continuation`). */
export function continuationLabel(session: SessionSummary): { title: string; detail: string } {
  const agent = session.agentType ?? "subagent";
  if (session.continuation === "resume") {
    return {
      title: `Continue ${agent}`,
      detail:
        "Your message goes to this subagent through its parent session, and it picks up with its full context here.",
    };
  }
  return {
    title: "Continue with its history",
    detail:
      session.status === "stopped"
        ? "Claude Code can't resume a stopped subagent, so a new agent carrying this transcript continues here."
        : "Claude Code can't resume this subagent, so a new agent carrying this transcript continues here.",
  };
}

const isPendingRequest = (item: ChatItem) =>
  (item.kind === "permission" || item.kind === "question") && item.status === "pending";

export function SessionComposer({
  session,
  pane,
  asking,
  act,
}: {
  session: SessionSummary;
  pane?: PaneId;
  /** True when this session's own transcript holds an unanswered request. */
  asking: boolean;
  act: (run: () => Promise<unknown>) => void;
}) {
  const [sending, setSending] = useState(false);
  const { projectId } = session;
  // Composer puts the text back when the send fails; the error shows here.
  const send = (text: string, images: ComposerImage[], files: ComposerFile[] = []) => {
    setSending(true);
    const sent = sendMessage(session.id, text, images, files).finally(() => setSending(false));
    act(() => sent);
    return sent;
  };
  const commands = useCallback(
    () => loadCatalog(projectId).then((c) => withHubCommands(c.commands)),
    [projectId],
  );
  const runCommand = useCallback((text: string) => runHubCommand(text, projectId), [projectId]);
  const files = useCallback((query: string) => searchFiles(projectId, query), [projectId]);
  const scope = useMemo(() => ({ project: projectId }), [projectId]);
  const chat = useMemo(() => ({ kind: "session" as const, id: session.id }), [session.id]);
  const waiting = session.status === "waiting";
  const working = canStop(session.status);
  const ownQuery = hasOwnQuery(session);
  // A session with dev-hub's tools only (a profile) edits nothing: no mode to pick, unless it
  // somehow left the default one and needs a way back.
  const hasMode = ownQuery && (!session.hubToolsOnly || session.permissionMode !== "default");
  return (
    <Composer
      onSend={send}
      files
      sending={sending}
      working={working}
      status={
        waiting
          ? "Waiting for your answer…"
          : "Claude is working… Messages you send now are read after its current step."
      }
      beforeSend={<ContextMeter context={session.context} />}
      scope={scope}
      chat={chat}
      chatName={session.title}
      contextWindow={session.context}
      onInterrupt={ownQuery ? () => act(() => interruptSession(session.id)) : undefined}
      onStop={canStopSession(session) ? () => act(() => stopSession(session.id)) : undefined}
      loadCommands={commands}
      runCommand={runCommand}
      searchFiles={files}
      onShiftTab={
        hasMode
          ? () => act(() => setPermissionMode(session.id, nextInCycle(session.permissionMode)))
          : undefined
      }
      toolbar={
        ownQuery ? (
          <>
            {hasMode && (
              <PermissionPicker
                mode={session.permissionMode}
                onChange={(mode) => act(() => setPermissionMode(session.id, mode))}
              />
            )}
            <ProviderPicker session={session} working={working} act={act} />
            <ModelPicker
              projectId={projectId}
              model={session.model}
              effort={session.effort}
              note={working ? "Applies from the next turn" : undefined}
              pane={pane}
              session={session}
              onChange={(patch) => act(() => configureSession(session.id, patch))}
            />
          </>
        ) : null
      }
      placeholder={
        waiting
          ? asking
            ? "Answer above, or message Claude…"
            : "A subsession needs your answer; open it above, or message Claude…"
          : session.kind === "subagent"
            ? "Message this subagent…"
            : session.status === "stopped" || session.status === "error"
              ? "Message Claude to resume…"
              : undefined
      }
    />
  );
}

function ContinuationNote({ session }: { session: SessionSummary }) {
  const { title, detail } = continuationLabel(session);
  return (
    <p className="truncate text-xs text-muted-foreground" title={detail}>
      <span className="font-medium text-foreground">{title}</span> · {detail}
    </p>
  );
}

function JumpIn({ session, onJumpIn }: { session: SessionSummary; onJumpIn: () => void }) {
  const { title, detail } = continuationLabel(session);
  const resume = session.continuation === "resume";
  return (
    <Alert>
      {resume ? <CornerDownRightIcon /> : <HistoryIcon />}
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-2">
        <span>{detail}</span>
        <Button size="sm" onClick={onJumpIn}>
          Jump in
        </Button>
      </AlertDescription>
    </Alert>
  );
}
