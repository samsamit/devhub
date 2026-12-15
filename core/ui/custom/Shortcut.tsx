// A shortcut on key caps: "⌘ ⇧ O", or "G then S" for a sequence. shadcn's
// Kbd and KbdGroup draw the caps; this reads a shortcut string the way the
// key handler does (core/client/keys.ts), for this platform.

import { Fragment } from "react";
import { isMac, shortcutKeys } from "../../client/keys.ts";
import { Kbd, KbdGroup } from "../components/kbd.tsx";
import { cn } from "../lib/utils.ts";

/**
 * `compact` draws each chord as one cap ("⇧⌘O"), the way menus show
 * shortcuts; use it where space is tight, e.g. beside a button label.
 */
export function Shortcut({
  keys,
  compact = false,
  className,
}: {
  keys: string;
  compact?: boolean;
  className?: string;
}) {
  const chords = shortcutKeys(keys, isMac);
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", className)}>
      {chords.map((chord, i) => (
        <Fragment key={i}>
          {i > 0 ? <span className="text-xs text-muted-foreground">then</span> : null}
          {compact ? (
            <Kbd>{chord.join(isMac ? "" : "+")}</Kbd>
          ) : (
            <KbdGroup>
              {chord.map((key, j) => (
                <Kbd key={j}>{key}</Kbd>
              ))}
            </KbdGroup>
          )}
        </Fragment>
      ))}
    </span>
  );
}
