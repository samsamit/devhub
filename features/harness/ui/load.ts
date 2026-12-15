// One verb result per view (live-data-ui: the UI reads through verbs only).
// The harness is read from Claude's files on demand: a view loads when it
// opens, on Refresh, and when dev-hub changes a harness file
// (`harness.changed`). Edits made outside dev-hub show on Refresh.

import type { HubEvent } from "@dev-hub/core";
import { callVerb, errorText, listenToHub } from "@dev-hub/core/client";
import { useCallback, useEffect, useRef, useState } from "react";

export type Loaded<T> =
  | { state: "loading" }
  | { state: "ready"; data: T }
  | { state: "error"; message: string };

/** Calls `name` with `input` (skipped while `input` is null) and again on `reload`. */
export function useVerb<T>(
  name: string,
  input: Record<string, unknown> | null,
): [Loaded<T>, () => void] {
  const key = input === null ? null : JSON.stringify(input);
  const [result, setResult] = useState<Loaded<T>>({ state: "loading" });
  const [round, setRound] = useState(0);
  const shownKey = useRef<string | null>(null);

  useEffect(() => {
    if (key === null) return;
    let live = true;
    // A reload keeps what is on screen (and any dialog open over it) until the new result lands.
    if (shownKey.current !== key) setResult({ state: "loading" });
    shownKey.current = key;
    callVerb<T>(name, JSON.parse(key))
      .then((data) => live && setResult({ state: "ready", data }))
      .catch((e: unknown) => live && setResult({ state: "error", message: errorText(e) }));
    return () => {
      live = false;
    };
  }, [name, key, round]);

  return [result, useCallback(() => setRound((r) => r + 1), [])];
}

/** What `harness.changed` carries: the project, the file or settings path and the change. */
export type HarnessChange = {
  projectId: string;
  path: string;
  change: "created" | "edited" | "deleted";
};

const isChange = (e: HubEvent): e is HubEvent & HarnessChange => e.type === "harness.changed";

/**
 * Calls `onChange` for every harness change dev-hub makes and after the event
 * socket reconnects (changes may have been missed); the list of skills or the
 * merged settings depend on many files, so views reload them whole.
 */
export function useHarnessChanges(onChange: (change: HarnessChange | null) => void) {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(
    () =>
      listenToHub({
        onEvent: (e) => {
          if (isChange(e)) latest.current(e);
        },
        onReconnect: () => latest.current(null),
      }),
    [],
  );
}

/** A verb call started from a button: busy while it runs, the refusal's message after. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = useCallback(async <T>(name: string, input: Record<string, unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      return await callVerb<T>(name, input);
    } catch (e) {
      setError(errorText(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, clear: useCallback(() => setError(undefined), []) };
}
