// The lead's row in the sidebar's top area (no header): its chat. "Lead"
// shows the lead's status as session rows do (a label in a status tone, never
// colour alone); its row actions start a new chat and open the lead's page in
// Settings (the projects it sees, its wakes, its notes). The wake's state is
// said on a line under it only when there is something to say: wakes paused
// (with Resume), or reports held because the chat failed (with Send now). The
// row is marked current while the chat is shown.
//
// The lead's helpers (T-65; helpers.ts) nest under it as session rows, with
// their project named; the row says their most urgent state too (needs you,
// error, unread), as a room's row says its members' (T-57), and a click while
// a helper waits opens its request beside the chat.

import {
  callVerb,
  errorText,
  openSettings,
  openView,
  TreeBranch,
  useShownChildren,
  useShownIn,
  useTreeExpanded,
} from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  RowMenus,
  SidebarButton,
  Spinner,
  cn,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  BellOffIcon,
  ChevronRightIcon,
  CircleXIcon,
  HandIcon,
  InboxIcon,
  MessageSquareDashedIcon,
  MessageSquarePlusIcon,
  SettingsIcon,
  SparklesIcon,
} from "lucide-react";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import {
  LEAD_SETTINGS,
  newLeadChat,
  openLead,
  useLeadSession,
  useLeadWake,
  wakeNotice,
} from "./data.ts";
import {
  HELPERS,
  helperSessions,
  leadSignal,
  type HelperSession,
  type LeadSignal,
} from "./helpers.ts";

const LEAD = { kind: "lead", params: {} };

const helpersSay = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

/**
 * The helpers under the lead's entry, as the tree places them (a ticket's are
 * gone from it). The same array until one of them changes, so another
 * session's status change leaves the entry alone (D13).
 */
function useHelpers(): readonly HelperSession[] {
  const keys = useShownChildren(HELPERS);
  const last = useRef<readonly HelperSession[]>([]);
  const read = useCallback(() => {
    const { items } = helperSessions.getState();
    const next = keys.flatMap((key) => {
      const s = items.get(key.slice("session:".length));
      return s ? [s] : [];
    });
    const prev = last.current;
    if (prev.length === next.length && prev.every((s, i) => s === next[i])) return prev;
    last.current = next;
    return next;
  }, [keys]);
  return useSyncExternalStore(helperSessions.subscribe, read, read);
}

/** Who a waiting or failed state is: the chat, its helpers, or both. */
function whoSays(signal: { own: boolean; helpers: number }, verb: "need you" | "failed") {
  const helpers =
    signal.helpers === 1 ? "1 helper" : signal.helpers > 1 ? `${signal.helpers} helpers` : "";
  if (signal.own && helpers) return `The lead and ${helpers} ${verb}`;
  if (signal.own) return verb === "failed" ? "The lead's chat failed" : "The lead needs you";
  if (signal.helpers === 1) return verb === "failed" ? "A helper failed" : "A helper needs you";
  return `${helpers} ${verb}`;
}

/** The entry's mark for its signal: a label with an icon, or an announced dot or spinner; never colour alone. */
function LeadMark({ signal }: { signal: LeadSignal | null }) {
  switch (signal?.kind) {
    case "waiting":
    case "error": {
      const waiting = signal.kind === "waiting";
      const Icon = waiting ? HandIcon : CircleXIcon;
      return (
        <span
          className={cn(
            "flex shrink-0 items-center gap-1 text-xs font-medium",
            waiting ? "text-status-waiting" : "text-status-danger",
          )}
          title={whoSays(signal, waiting ? "need you" : "failed")}
        >
          <Icon aria-hidden className="size-3.5" />
          {waiting ? "Needs you" : "Error"}
        </span>
      );
    }
    case "running":
      return signal.own ? (
        <span className="text-xs font-medium text-status-info">Running</span>
      ) : (
        <span
          className="flex size-3.5 shrink-0 items-center justify-center"
          title={helpersSay(signal.helpers, "A helper is at work", "helpers at work")}
        >
          <Spinner aria-hidden className="size-3.5 text-status-info" />
          <span className="sr-only">
            {helpersSay(signal.helpers, "A helper is at work", "helpers at work")}
          </span>
        </span>
      );
    case "unread": {
      // The lead replied, or a helper finished, while the person looked elsewhere (T-56).
      const says = signal.own
        ? "Unread"
        : helpersSay(signal.helpers, "A helper finished", "helpers finished");
      return (
        <span className="flex size-3.5 shrink-0 items-center justify-center" title={says}>
          <span aria-hidden className="size-2 rounded-full bg-status-info" />
          <span className="sr-only">{says}</span>
        </span>
      );
    }
    default:
      return null;
  }
}

/** A started lead resumes (fresh brief) into its chat; otherwise the `lead` view explains it. */
async function openFromSidebar() {
  try {
    const { lead } = await callVerb<{ lead: { sessionId: string | null } | null }>("lead.visible");
    if (lead?.sessionId) return await openLead("center");
  } catch {
    // The `lead` view shows the error and a retry.
  }
  openView(LEAD);
}

export function LeadRow() {
  const lead = useLeadSession();
  const sessionId = lead?.sessionId ?? "";
  const chatPane = useShownIn({ kind: "session", params: { id: sessionId } });
  const chatShown = chatPane !== null && sessionId !== "";
  const leadShown = useShownIn(LEAD) !== null;
  const wake = useLeadWake();
  const helpers = useHelpers();
  const [open, setOpen] = useTreeExpanded(HELPERS, true);
  const signal = leadSignal(lead, helpers);
  const notice = sessionId ? wakeNotice(lead?.status, wake) : null;
  const [error, setError] = useState<string>();
  const startNew = (forget: boolean) => {
    setError(undefined);
    newLeadChat(forget, chatPane === "right" ? "right" : "center").catch((e: unknown) =>
      setError(`Couldn't start a new chat: ${errorText(e)}`),
    );
  };
  const resume = (failed: string) => {
    setError(undefined);
    callVerb("lead.resumeWakes", {}).catch((e: unknown) => setError(`${failed}: ${errorText(e)}`));
  };
  // Only a lead that has a chat starts a new one; before that, the row starts the first.
  const actions = (): RowAction[] => [
    ...(sessionId
      ? ([
          {
            type: "item",
            label: "New chat",
            icon: MessageSquarePlusIcon,
            onSelect: () => startNew(false),
          },
          {
            type: "item",
            label: "New chat, forget this one",
            icon: MessageSquareDashedIcon,
            onSelect: () => startNew(true),
          },
          { type: "separator" },
        ] satisfies RowAction[])
      : []),
    {
      type: "item",
      label: "Lead settings…",
      icon: SettingsIcon,
      afterClose: true,
      onSelect: () => openSettings(LEAD_SETTINGS),
    },
  ];
  const chat = (
    <SidebarButton
      className="min-w-0 flex-1"
      aria-current={chatShown || leadShown ? "page" : undefined}
      onClick={() => {
        void openFromSidebar();
        // A helper waits: its request opens beside the chat (as a room's member, T-57).
        if (signal?.kind === "waiting" && signal.sessionId) {
          openView({ kind: "session", params: { id: signal.sessionId } }, "right");
        }
      }}
      icon={<SparklesIcon />}
      trailing={<LeadMark signal={signal} />}
    >
      Lead
    </SidebarButton>
  );
  const toggle =
    helpers.length > 0 ? (
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0 text-muted-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
          aria-label={
            open
              ? `Hide the lead's helper sessions (${helpers.length})`
              : `Show the lead's helper sessions (${helpers.length})`
          }
        >
          <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
        </Button>
      </CollapsibleTrigger>
    ) : null;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col">
      {/* The toggle sits beside the row, clear of the menu's "…" that covers the row's end. */}
      <div className="flex min-w-0 items-center">
        <RowMenus label="the lead's chat" actions={actions} overlay className="flex-1">
          {chat}
        </RowMenus>
        {toggle}
      </div>
      {helpers.length > 0 ? (
        <CollapsibleContent>
          <div data-lead-helpers>
            <TreeBranch node={HELPERS} />
          </div>
        </CollapsibleContent>
      ) : null}
      {notice && (
        <div
          role="status"
          title={notice.hint}
          className="flex items-center gap-2 px-2 py-1 text-xs"
        >
          {notice.action === "Resume" ? (
            <BellOffIcon className="size-4 shrink-0 text-status-waiting" aria-hidden />
          ) : (
            <InboxIcon className="size-4 shrink-0 text-status-danger" aria-hidden />
          )}
          <span className="min-w-0 flex-1 text-muted-foreground">{notice.text}</span>
          <Button
            variant="outline"
            size="xs"
            title={notice.hint}
            onClick={() =>
              resume(
                notice.action === "Resume"
                  ? "Couldn't resume the wakes"
                  : "Couldn't send the reports",
              )
            }
          >
            {notice.action}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="px-2 py-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </Collapsible>
  );
}
