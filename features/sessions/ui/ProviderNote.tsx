// At a session's composer (docs/specs/providers.md 3): one line, only when no
// provider uses the config folder the session's history is in, so it can't
// continue; it says how to fix that. Which provider a session runs on shows
// in its picker (ProviderPicker.tsx). Also the colour dot both use, and the
// session's own provider on its sidebar row and in its header once there are
// two (T-15), so a session still on a full provider shows.

import { openSettings } from "@dev-hub/core/client";
import { Button, cn } from "@dev-hub/core/ui";
import { TriangleAlertIcon } from "lucide-react";
import type { SessionSummary } from "../chat.ts";
import { providerOf, type ProviderColor } from "../providers.ts";
import { PROVIDERS_SETTINGS } from "./Account.tsx";
import { useAllProviders, useAutoSwitch, useNow, useProvidersLoad } from "./providers-data.ts";
import { COLOR_DOT, sessionProvider } from "./providers-view.ts";

export function ColorDot({ color, className }: { color: ProviderColor; className?: string }) {
  return (
    <span aria-hidden className={cn("size-2 shrink-0 rounded-full", COLOR_DOT[color], className)} />
  );
}

export function ProviderNote({ session }: { session: SessionSummary }) {
  useProvidersLoad();
  const providers = useAllProviders();
  // A subagent inside its parent's process runs on its parent's provider.
  const ownQuery = session.kind === "session" || session.claudeSessionId !== null;
  if (!ownQuery || providers.length === 0) return null;
  const { reason } = providerOf(session, providers);
  if (!reason) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-status-danger"
    >
      <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{reason}</span>
      <Button variant="outline" size="xs" onClick={() => openSettings(PROVIDERS_SETTINGS)}>
        Manage providers
      </Button>
    </div>
  );
}

/** The provider a session runs on, as `sessionProvider` reads it; none with one provider. */
function useSessionProvider(session: SessionSummary) {
  useProvidersLoad();
  const providers = useAllProviders();
  const settings = useAutoSwitch();
  const now = useNow();
  return sessionProvider(session, providers, settings, now);
}

/**
 * On a session's sidebar row: its provider's colour. Ringed red while that
 * provider is full and nothing can take the session; amber while it's full
 * but auto-switch moves it at its next turn.
 */
export function SessionProviderDot({ session }: { session: SessionSummary }) {
  const on = useSessionProvider(session);
  if (!on) return null;
  const text = `Runs on ${on.provider.name}${
    on.stuck
      ? ", at its usage limit"
      : on.full
        ? ", at its usage limit; moves at its next turn"
        : ""
  }`;
  return (
    <span title={text} className="flex shrink-0 items-center">
      <ColorDot
        color={on.provider.color}
        className={
          on.full
            ? cn(
                "ring-2 ring-offset-1 ring-offset-background",
                on.stuck ? "ring-status-danger" : "ring-status-warning",
              )
            : undefined
        }
      />
      <span className="sr-only">{text}</span>
    </span>
  );
}

/** In a session's header: its provider's colour and name, and its limit while full. */
export function SessionProviderLabel({ session }: { session: SessionSummary }) {
  const on = useSessionProvider(session);
  if (!on) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="sr-only">Provider:</span>
      <ColorDot color={on.provider.color} />
      <span className="truncate">{on.provider.name}</span>
      {on.stuck ? (
        <span className="shrink-0 text-status-danger">· limit reached</span>
      ) : on.full ? (
        <span className="shrink-0">· limit reached, moves at its next turn</span>
      ) : null}
    </span>
  );
}
