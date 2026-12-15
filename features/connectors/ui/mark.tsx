// The project's source mark (docs/specs/connectors.md 13.2), a badge on
// tickets' `tickets.project` outlet: quiet while the project syncs, a warning
// tone and "Not syncing" when it doesn't, named by the link's label. On the
// board it is a small menu (Sync now, Ticket source settings); in the
// sidebar's project header it is passive. Nothing for a project not linked.

import { errorText } from "@dev-hub/core/client";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  cn,
} from "@dev-hub/core/ui";
import { RefreshCwIcon, Settings2Icon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { syncNow, useConnectorsLoad, useLink } from "./data.ts";
import { openProjectSource, statusOf } from "./parts.tsx";

export function SourceMark({ id, passive }: { id: string; passive: boolean }) {
  useConnectorsLoad();
  const c = useLink(id);
  const [error, setError] = useState<string>();
  if (!c) return null;
  const status = statusOf(c, Date.now());
  // Edits that didn't reach the source are said on the mark too (slice 2).
  const unsent = c.unsent > 0 ? `${c.unsent} unsent` : "";
  const title =
    `${c.label}: ${c.targetKey} · ${c.targetName}\n${status.ok ? status.detail : `${status.label}: ${status.detail}`}` +
    (unsent
      ? `\n${c.unsent} edit${c.unsent === 1 ? "" : "s"} not in ${c.label} yet: see the ticket`
      : "");
  const face = (
    <>
      {(!status.ok || unsent) && <TriangleAlertIcon className="size-3.5" aria-hidden />}
      {/* Kept narrow (the sidebar's project header shows it too): the count stands in for the key. */}
      <span>{!status.ok ? "Not syncing" : unsent || c.targetKey}</span>
    </>
  );
  const tone = status.ok && !unsent ? "text-muted-foreground" : "text-status-warning";
  if (passive) {
    // The sidebar's header is narrow: an icon whose shape and label say the state.
    const Icon = status.ok && !unsent ? RefreshCwIcon : TriangleAlertIcon;
    return (
      <span
        role="img"
        className={cn("flex shrink-0 items-center px-1", tone)}
        title={title}
        aria-label={
          (status.ok ? `Synced with ${c.label}: ${c.targetKey}` : `${c.label}: not syncing`) +
          (unsent ? `; ${unsent}` : "")
        }
      >
        <Icon className="size-3.5" aria-hidden />
      </span>
    );
  }
  return (
    <DropdownMenu onOpenChange={() => setError(undefined)}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className={cn("gap-1 font-normal", tone)}
          title={title}
          aria-label={`${c.label}: ${status.ok ? `synced with ${c.targetKey}` : "not syncing"}${unsent ? `; ${unsent}` : ""}`}
        >
          {face}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-72">
        <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
          <span className="font-medium">
            {c.label} · {c.targetKey} · {c.targetName}
          </span>
          <span className={cn("text-xs", tone)}>
            {status.ok ? status.detail : `${status.label}: ${status.detail}`}
          </span>
          {unsent && (
            <span className="text-xs text-status-warning">
              {c.unsent} edit{c.unsent === 1 ? " isn't" : "s aren't"} in {c.label} yet; each shows
              on its ticket's page.
            </span>
          )}
          {error && <span className="text-xs text-status-danger">{error}</span>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={(e) => {
            e.preventDefault();
            syncNow(id).catch((err: unknown) => setError(errorText(err)));
          }}
        >
          <RefreshCwIcon />
          Sync now
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openProjectSource(id)}>
          <Settings2Icon />
          Ticket source settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
