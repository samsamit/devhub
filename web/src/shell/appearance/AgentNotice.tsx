// An agent changed the appearance (docs/specs/appearance.md 7, ADR 0010):
// every window says so for 20 seconds, with Undo, which puts back the
// revision from before the agent's run of changes, only if nothing came
// since. The person's own changes say nothing. One store holds the notice;
// the shell draws it, and Settings draws it inside its dialog while open (a
// modal dialog hides and traps everything outside it). Built from the kit's
// Alert and Button.

import {
  callVerb,
  errorText,
  latestAppearance,
  observable,
  openSettings,
  SETTINGS_APPEARANCE,
  useSettings,
  type AppearanceEvent,
} from "@dev-hub/core/client";
import { Alert, AlertDescription, AlertTitle, Button } from "@dev-hub/core/ui";
import { PaletteIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

/** How long the notice stays, unless the person acts on it. */
export const NOTICE_MS = 20_000;

type Notice = {
  change: AppearanceEvent;
  /** The revision in force before the agent's first change of this run: what Undo puts back. */
  before: number;
};

export const notice = observable<Notice | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let seen: AppearanceEvent | null = null;

function onChange() {
  const change = latestAppearance.get();
  if (change === seen) return;
  seen = change;
  clearTimeout(timer);
  if (!change || change.by?.kind !== "agent") {
    // A change by the person (an undo too) ends the notice.
    notice.set(null);
    return;
  }
  const now = notice.get();
  notice.set({ change, before: now ? now.before : change.revision - 1 });
  timer = setTimeout(() => notice.set(null), NOTICE_MS);
}

let following = false;
/** Starts turning agent changes into the notice; the first drawn notice calls it. */
function follow() {
  if (following) return;
  following = true;
  latestAppearance.subscribe(onChange);
  onChange();
}

/** Drops the notice (tests, and Keep it). */
export function dismissNotice() {
  clearTimeout(timer);
  notice.set(null);
}

/**
 * The notice. `place` says where it draws: the shell's copy only while
 * Settings is closed, the dialog's only while it is open.
 */
export function AgentAppearanceNotice({ place = "shell" }: { place?: "shell" | "settings" }) {
  follow();
  const shown = useSyncExternalStore(notice.subscribe, notice.get);
  const settingsOpen = useSettings().open;
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!shown || settingsOpen !== (place === "settings")) return null;
  const undo = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await callVerb("hub.undoAppearance", {
        revision: shown.before,
        current: shown.change.revision,
      });
      dismissNotice();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
      <Alert role="status" className="pointer-events-auto w-auto max-w-md shadow-lg">
        <PaletteIcon />
        <AlertTitle>An agent changed the appearance</AlertTitle>
        <AlertDescription className="flex flex-col gap-2">
          {error ? <span className="text-status-danger">{error}</span> : null}
          <span className="flex flex-wrap gap-2">
            <Button size="xs" disabled={busy} onClick={() => void undo()}>
              Undo
            </Button>
            {place === "shell" ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  dismissNotice();
                  openSettings(SETTINGS_APPEARANCE);
                }}
              >
                Open Appearance
              </Button>
            ) : null}
            <Button size="xs" variant="ghost" onClick={dismissNotice}>
              Keep it
            </Button>
          </span>
        </AlertDescription>
      </Alert>
    </div>
  );
}
