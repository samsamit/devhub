// The appearance's history in Settings (docs/specs/appearance.md 8.1, 8.8):
// who changed it and when, what changed, Undo of the latest change, and a
// way back to any kept revision. Read through hub.appearanceHistory, again
// whenever a revision is saved; going back is hub.undoAppearance.

import { callVerb, errorText, type AppearanceBy } from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Skeleton,
} from "@dev-hub/core/ui";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { ago, changedWords, whoWords } from "./history.ts";

type Revision = { revision: number; at: string; by: AppearanceBy; changed: string[] | null };

/** "Last changed by …", with Undo of that change. */
export function LastChange({
  revision,
  by,
  at,
  disabled,
  onError,
}: {
  revision: number;
  by: AppearanceBy | null;
  at: string | null;
  /** A draft is open: undoing would be refused against it, so save or discard first. */
  disabled: boolean;
  onError: (message: string) => void;
}) {
  if (revision === 0 || !at)
    return <span className="text-xs text-muted-foreground">Never changed.</span>;
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span title={new Date(at).toLocaleString()}>
        Last changed by {whoWords(by)}, {ago(at, Date.now())}.
      </span>
      <Button
        variant="outline"
        size="xs"
        disabled={disabled}
        title={disabled ? "Save or discard your edits first" : undefined}
        onClick={() =>
          void callVerb("hub.undoAppearance", { current: revision }).catch((e: unknown) =>
            onError(errorText(e)),
          )
        }
      >
        Undo that change
      </Button>
    </span>
  );
}

export function History({ revision, disabled }: { revision: number; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Revision[] | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!open) return;
    let live = true;
    setError(undefined);
    callVerb<{ revisions: Revision[] }>("hub.appearanceHistory", { limit: 30 })
      .then((out) => live && setList(out.revisions))
      .catch((e: unknown) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [open, revision]);
  const goBack = (to: number) => {
    setError(undefined);
    void callVerb("hub.undoAppearance", { revision: to, current: revision }).catch((e: unknown) =>
      setError(errorText(e)),
    );
  };
  const now = Date.now();
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-2">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="self-start px-1">
          <ChevronRightIcon
            className={open ? "rotate-90 transition-transform" : "transition-transform"}
          />
          History
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {error ? (
          <p role="alert" className="mb-2 text-sm text-status-danger">
            {error}
          </p>
        ) : null}
        {list === null ? (
          error ? null : (
            <Skeleton className="h-16 w-full" />
          )
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing yet: changes you or an agent save show here.
          </p>
        ) : (
          <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {list.map((r, i) => (
              <li
                key={r.revision}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 p-2 text-sm"
              >
                <span className="w-10 shrink-0 font-mono text-xs text-muted-foreground">
                  #{r.revision}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{whoWords(r.by)}</span>
                  <span className="text-muted-foreground" title={new Date(r.at).toLocaleString()}>
                    {" "}
                    · {ago(r.at, now)} · {changedWords(r.changed)}
                  </span>
                </span>
                {i === 0 ? (
                  <span className="text-xs text-muted-foreground">In force</span>
                ) : (
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={disabled}
                    onClick={() => goBack(r.revision)}
                  >
                    Go back to this<span className="sr-only"> (revision {r.revision})</span>
                  </Button>
                )}
              </li>
            ))}
          </ol>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
