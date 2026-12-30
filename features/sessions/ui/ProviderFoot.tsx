// Where new sessions run, in view once there are two providers
// (docs/specs/providers.md 7, T-15): one line at the sidebar's foot. Normally
// the default, quietly, with its 5-hour window as a thin bar (LOCAL-67): always
// that one, however full the week is (T-104).
// While auto-switch covers a full default, the provider new sessions go to,
// calm, marked as switched; amber when that one is past the threshold too or
// the default is with nowhere to go; red only when new turns can't run
// (`footStatus`). It opens a menu to make another the default and "Manage
// providers…". Hovering or focusing it shows a card with every provider's
// windows with their pace (T-89), status and sessions. The palette gets "Provider: make … the default".
// Once another provider is in use too (sessions run on it, or auto-switch
// sends new sessions there), the line lists each compactly, the default
// first, with its 5-hour window's bar; the one new sessions start on is
// marked "new" (T-61). One whose usage isn't read yet says so, and the menu
// offers a check of it: the start-up check, no model request.
// Changing it moves no session: each keeps its own, switched in its composer.

import { openSettings, type PaletteItem, type PaletteSource } from "@dev-hub/core/client";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Separator,
  SidebarButton,
  cn,
} from "@dev-hub/core/ui";
import {
  ArrowRightLeftIcon,
  ChevronsUpDownIcon,
  RefreshCwIcon,
  SettingsIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PROVIDERS_SETTINGS } from "./Account.tsx";
import { errorText, sessionsStore } from "./data.ts";
import { ColorDot } from "./ProviderNote.tsx";
import {
  loadProviders,
  makeDefault,
  useAllProviders,
  useAutoSwitch,
  useNow,
  useProvidersLoad,
} from "./providers-data.ts";
import {
  footDetail,
  footLabel,
  footRows,
  footStatus,
  footSummary,
  fullestRow,
  providerStatusText,
  runningOn,
  unreadProviders,
  usageEmpty,
  FOOT_TROUBLE,
  type FootRow,
  type FootStatus,
  type UsageCheck,
  type UsageRow,
} from "./providers-view.ts";
import type { ProviderSummary } from "../providers.ts";
import { UsageAge, UsageBar, UsageBars, UsageMeter } from "./UsageBars.tsx";

export function ProviderFoot() {
  useProvidersLoad();
  const all = useAllProviders();
  const now = useNow();
  const autoSwitch = useAutoSwitch();
  const [error, setError] = useState<string>();
  const [menu, setMenu] = useState(false);
  const [card, setCard] = useState(false);
  /** The usage checks asked for from the menu, by provider. */
  const [checks, setChecks] = useState<ReadonlyMap<string, UsageCheck>>(new Map());
  /** Closing the menu hands focus back to the button: that focus doesn't open the card. */
  const refocused = useRef(false);
  const running = useRunningOn(all);
  if (all.length < 2) return null;
  const chosen = all.find((p) => p.default) ?? all[0]!;
  const status = footStatus(all, autoSwitch, now);
  const shown = status.provider;
  const detail = footDetail(status, now);
  const summary = footSummary(status, autoSwitch, now);
  const rows = footRows(all, status, running, now, checks);
  const many = rows.length > 1;
  const only = rows[0]!;
  const unread = unreadProviders(rows);
  const mark = (id: string, check: UsageCheck | null) =>
    setChecks((old) => {
      const next = new Map(old);
      if (check) next.set(id, check);
      else next.delete(id);
      return next;
    });
  /** A start-up check of that provider only: no model request. */
  const check = (p: ProviderSummary) => {
    setError(undefined);
    mark(p.id, "checking");
    loadProviders(true, p.id).then(
      () => mark(p.id, "checked"),
      (e: unknown) => {
        mark(p.id, null);
        setError(`Couldn't check ${p.name}'s usage: ${errorText(e)}`);
      },
    );
  };
  const choose = (id: string) => {
    setError(undefined);
    makeDefault(id).catch((e: unknown) => setError(errorText(e)));
  };
  return (
    <div className="flex flex-col">
      <HoverCard
        open={card && !menu}
        onOpenChange={(open) => {
          if (open && refocused.current) {
            refocused.current = false;
            return;
          }
          setCard(open);
        }}
        openDelay={300}
        closeDelay={100}
      >
        <DropdownMenu
          open={menu}
          onOpenChange={(open) => {
            setMenu(open);
            if (open) setCard(false);
          }}
        >
          <HoverCardTrigger asChild>
            <DropdownMenuTrigger asChild>
              <SidebarButton
                line={many || detail !== null}
                className="text-xs text-muted-foreground"
                icon={many ? undefined : <ColorDot color={shown.color} />}
                trailing={<ChevronsUpDownIcon aria-hidden />}
                aria-label={footLabel(status, rows, now)}
              >
                {many ? (
                  <span className="flex flex-col gap-1">
                    {rows.map((r) => (
                      <span key={r.provider.id} className="flex flex-col">
                        <FootRowLine row={r} status={status} />
                        {r.blocked ? (
                          <span className="flex gap-1.5">
                            <span aria-hidden className="size-4 shrink-0" />
                            <span className="text-status-danger">{r.blocked}</span>
                          </span>
                        ) : null}
                      </span>
                    ))}
                    {detail ? (
                      <span className="flex gap-1.5">
                        <span aria-hidden className="size-4 shrink-0" />
                        <span className={TONE_TEXT[status.tone]}>{detail}</span>
                      </span>
                    ) : null}
                  </span>
                ) : (
                  <span className="flex min-w-0 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn("min-w-0 truncate", detail && "font-medium text-foreground")}
                      >
                        {shown.name}
                      </span>
                      {only.row ? (
                        <>
                          <UsageMeter row={only.row} className="w-10 shrink-0" />
                          <span className="shrink-0 tabular-nums">
                            {only.row.percent === null ? "—" : `${only.row.percent}%`}
                          </span>
                        </>
                      ) : (
                        <EmptyText empty={only.empty} />
                      )}
                      {detail ? null : <ToneIcon status={status} />}
                    </span>
                    {detail ? (
                      // The mark belongs to the words, not to the 5-hour figure above.
                      <span className={cn("flex gap-1", TONE_TEXT[status.tone])}>
                        <span className="flex h-lh shrink-0 items-center">
                          <ToneIcon status={status} />
                        </span>
                        <span>{detail}</span>
                      </span>
                    ) : null}
                  </span>
                )}
              </SidebarButton>
            </DropdownMenuTrigger>
          </HoverCardTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            className="w-72"
            onCloseAutoFocus={() => {
              // The card opens after its delay; a hover after that opens it again.
              refocused.current = true;
              setTimeout(() => (refocused.current = false), 600);
            }}
          >
            <DropdownMenuLabel>Default for new sessions</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={chosen.id}
              onValueChange={(id) => id !== chosen.id && choose(id)}
            >
              {all.map((p) => {
                const row = fullestRow(p, now);
                return (
                  <DropdownMenuRadioItem key={p.id} value={p.id} className="items-start">
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="flex items-center gap-2">
                        <ColorDot color={p.color} />
                        <span className="truncate" title={p.name}>
                          {p.name}
                        </span>
                        <UsageAge provider={p} now={now} />
                      </span>
                      {row ? (
                        <UsageBar row={row} />
                      ) : (
                        <span className="text-xs text-muted-foreground">{usageEmpty(p)}</span>
                      )}
                    </span>
                  </DropdownMenuRadioItem>
                );
              })}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            {unread.map((p) => (
              <DropdownMenuItem
                key={p.id}
                disabled={checks.get(p.id) === "checking"}
                onSelect={() => check(p)}
              >
                <RefreshCwIcon />
                Check {p.name}'s usage
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onSelect={() => openSettings(PROVIDERS_SETTINGS)}>
              <SettingsIcon />
              Manage providers…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <HoverCardContent
          side="top"
          align="start"
          className="flex max-h-(--radix-hover-card-content-available-height) w-80 flex-col gap-3 overflow-y-auto"
        >
          <p className="text-xs text-muted-foreground">Usage limits. {summary}</p>
          {all.map((p, i) => {
            const state = providerStatusText(p, status, autoSwitch, now);
            return (
              <section key={p.id} aria-label={p.name} className="flex flex-col gap-2">
                {i > 0 ? <Separator /> : null}
                <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium">
                  <ColorDot color={p.color} />
                  {/* Whole here: the foot cuts a long name, and its card is where it is read (T-120). */}
                  <span className="min-w-0 break-words">{p.name}</span>
                  {p.default ? (
                    <span className="shrink-0 text-xs font-normal text-muted-foreground">
                      Default
                    </span>
                  ) : null}
                  <UsageAge provider={p} now={now} />
                </h3>
                <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                  {state ? (
                    <span className={state === "Limit reached" ? "text-status-danger" : undefined}>
                      {state}
                    </span>
                  ) : null}
                  <span>{sessionsText(running.get(p.id) ?? 0)}</span>
                </p>
                <UsageBars provider={p} now={now} pace />
              </section>
            );
          })}
        </HoverCardContent>
      </HoverCard>
      {error && (
        <p role="alert" className="px-2 pb-1 text-xs text-status-danger">
          {error}
        </p>
      )}
    </div>
  );
}

const TONE_TEXT: Record<FootStatus["tone"], string> = {
  quiet: "",
  info: "",
  warning: "text-status-warning",
  danger: "text-status-danger",
};

/** The foot's mark: switched (calm), amber or red; none when all is well. */
function ToneIcon({ status }: { status: FootStatus }) {
  if (status.tone === "danger")
    return <TriangleAlertIcon className="size-3.5 text-status-danger" aria-hidden />;
  if (status.tone === "warning") {
    return <TriangleAlertIcon className="size-3.5 text-status-warning" aria-hidden />;
  }
  if (status.kind === "covered") {
    return <ArrowRightLeftIcon className="size-3.5 text-status-info" aria-hidden />;
  }
  return null;
}

/** The "new" chip's tone: calm unless where new sessions go is itself in trouble. */
const TONE_CHIP: Record<FootStatus["tone"], string> = {
  quiet: "bg-status-info-soft text-status-info",
  info: "bg-status-info-soft text-status-info",
  warning: "bg-status-warning-soft text-status-warning",
  danger: "bg-status-danger-soft text-status-danger",
};

/** A window's percent and mark by its state: words and an icon beside the colour. */
const ROW_TEXT: Record<UsageRow["state"], string> = {
  ok: "",
  near: "text-status-warning",
  reached: "text-status-danger",
  reset: "",
};

/**
 * One provider in the foot's list: dot, name, a "new" chip where new
 * sessions start, then its 5-hour window's bar and percent (or why there is
 * no bar), so the bars line up, and a warning mark near or at the limit, red
 * too when another window blocks it (the line under it names that one). The button's label says it all in words;
 * this is what the eye reads.
 */
function FootRowLine({ row: r, status }: { row: FootRow; status: FootStatus }) {
  const mark = r.blocked ? "reached" : (r.row?.state ?? "ok");
  const warn = mark === "near" || mark === "reached";
  return (
    <span data-foot-row className="flex min-w-0 items-center gap-1.5">
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
        <ColorDot color={r.provider.color} />
      </span>
      <span className={cn("min-w-0 truncate", r.target && "font-medium text-foreground")}>
        {r.provider.name}
      </span>
      {r.target ? (
        <span
          className={cn(
            "flex shrink-0 items-center gap-0.5 rounded-sm px-1 leading-4 font-medium",
            TONE_CHIP[status.tone],
          )}
        >
          new
          <ToneIcon status={status} />
        </span>
      ) : null}
      {r.row ? (
        <>
          <UsageMeter row={r.row} className="ml-auto w-10 shrink-0" />
          <span className={cn("w-8 shrink-0 text-end tabular-nums", ROW_TEXT[r.row.state])}>
            {r.row.percent === null ? "—" : `${r.row.percent}%`}
          </span>
        </>
      ) : (
        <EmptyText empty={r.empty} className="ml-auto" />
      )}
      <span aria-hidden className="flex size-3 shrink-0 items-center">
        {warn ? <TriangleAlertIcon className={cn("size-3", ROW_TEXT[mark])} /> : null}
      </span>
    </span>
  );
}

/** Why a provider has no bar; amber for what a person should notice. */
function EmptyText({ empty, className }: { empty: FootRow["empty"]; className?: string }) {
  return (
    <span
      className={cn(
        "shrink-0",
        empty && FOOT_TROUBLE.has(empty) && "text-status-warning",
        className,
      )}
    >
      {empty}
    </span>
  );
}

const sessionsText = (n: number) =>
  n === 0 ? "No sessions running" : `${n} session${n === 1 ? "" : "s"} running`;

/** Sessions under way on each provider, live; re-renders only when a count changes. */
function useRunningOn(all: readonly ProviderSummary[]): Map<string, number> {
  const read = useCallback(
    () =>
      [...runningOn(sessionsStore.getState().items.values(), all)]
        .map(([id, n]) => `${id}=${n}`)
        .join(";"),
    [all],
  );
  const key = useSyncExternalStore(sessionsStore.subscribe, read, read);
  return useMemo(
    () =>
      new Map(
        key === ""
          ? []
          : key.split(";").map((pair) => {
              const [id, n] = pair.split("=");
              return [id!, Number(n)] as const;
            }),
      ),
    [key],
  );
}

/** "Provider: make … the default" for each other provider, once there are two. */
function useProviderItems(): PaletteItem[] {
  useProvidersLoad();
  const all = useAllProviders();
  return useMemo(
    () =>
      all.length < 2
        ? []
        : all
            .filter((p) => !p.default)
            .map((p) => ({
              id: p.id,
              title: `Provider: make ${p.name} the default`,
              detail: p.folder,
              keywords: ["default", "provider", "account", "subscription", "limit"],
              open: () => void makeDefault(p.id).catch(() => undefined),
            })),
    [all],
  );
}

export const providersPalette: PaletteSource = {
  id: "sessions.providers",
  group: "Provider",
  useItems: useProviderItems,
};
