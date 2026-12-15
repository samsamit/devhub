// Settings → Providers, the auto-switch block over the list
// (docs/specs/auto-switch.md, section 6): the switch, the threshold, and the
// order of providers it may use (the default first and fixed), then one line
// per config folder saying which providers sessions can move between. Each
// change is saved at once through sessions.setAutoSwitch (P4).

import { Button, Checkbox, Label, Slider, Switch } from "@dev-hub/core/ui";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useId, useState } from "react";
import {
  THRESHOLD_MAX,
  THRESHOLD_MIN,
  folderGroupsText,
  type AutoSwitchSettings,
} from "../auto-switch.ts";
import type { ProviderSummary } from "../providers.ts";
import { errorText } from "./data.ts";
import { ColorDot } from "./ProviderNote.tsx";
import { setAutoSwitch, useAllProviders, useAutoSwitch } from "./providers-data.ts";

export function AutoSwitchBlock() {
  const settings = useAutoSwitch();
  const all = useAllProviders();
  const [error, setError] = useState<string>();
  const ids = { on: useId(), threshold: useId() };
  const saving = (patch: Partial<AutoSwitchSettings>) => {
    setError(undefined);
    return setAutoSwitch(patch).catch((e: unknown) => setError(errorText(e)));
  };
  const save = (patch: Partial<AutoSwitchSettings>) => void saving(patch);
  const byDefault = all.find((p) => p.default) ?? all[0];
  const others = all.filter((p) => p !== byDefault);
  // The order's providers in order, then the others, which it never uses.
  const ranked = settings.order.flatMap((id) => others.find((p) => p.id === id) ?? []);
  const rest = others.filter((p) => !settings.order.includes(p.id));
  // Moves within the order as shown: the default, ranked before it became the default, is left out.
  const move = (id: string, by: -1 | 1) => {
    const order = ranked.map((p) => p.id);
    const at = order.indexOf(id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= order.length) return;
    [order[at], order[to]] = [order[to]!, order[at]!];
    save({ order });
  };
  const use = (id: string, on: boolean) =>
    save({ order: on ? [...settings.order, id] : settings.order.filter((o) => o !== id) });
  const groups = folderGroupsText(all);
  return (
    <section aria-label="Auto-switch" className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Label htmlFor={ids.on} className="font-medium">
            Auto-switch
          </Label>
          <p className="text-sm text-muted-foreground">
            Move a session to another provider before its next turn when its own is nearly full.
          </p>
        </div>
        <Switch id={ids.on} checked={settings.on} onCheckedChange={(on) => save({ on })} />
      </div>
      {settings.on ? (
        <>
          <Threshold
            id={ids.threshold}
            value={settings.threshold}
            save={(threshold) => saving({ threshold })}
          />
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Order</span>
            {others.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Add a second provider to use auto-switch.
              </p>
            ) : (
              <ol aria-label="Providers auto-switch may use" className="flex flex-col gap-1">
                {byDefault ? (
                  <li className="flex min-h-8 items-center gap-2 px-1 text-sm">
                    <span className="w-4 text-end text-xs text-muted-foreground tabular-nums">
                      1
                    </span>
                    <ColorDot color={byDefault.color} />
                    <span className="min-w-0 truncate" title={byDefault.name}>
                      {byDefault.name}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      Default, tried first
                    </span>
                  </li>
                ) : null}
                {ranked.map((p, i) => (
                  <OrderRow
                    key={p.id}
                    provider={p}
                    place={i + 2}
                    used
                    use={(on) => use(p.id, on)}
                    up={i > 0 ? () => move(p.id, -1) : undefined}
                    down={i < ranked.length - 1 ? () => move(p.id, 1) : undefined}
                  />
                ))}
                {rest.map((p) => (
                  <OrderRow key={p.id} provider={p} used={false} use={(on) => use(p.id, on)} />
                ))}
              </ol>
            )}
            {others.length > 0 && settings.order.length === 0 ? (
              <p role="status" className="text-sm text-status-warning">
                Add a provider to the order to use auto-switch.
              </p>
            ) : null}
          </div>
          {groups.length > 0 ? (
            <ul aria-label="Which sessions can move" className="flex flex-col gap-0.5">
              {groups.map((line) => (
                <li key={line} className="text-xs text-muted-foreground">
                  {line}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      ) : null}
    </section>
  );
}

/** The threshold as a whole percent on a slider, saved when the thumb is let go or a key moves it. */
function Threshold({
  id,
  value,
  save,
}: {
  id: string;
  value: number;
  save: (threshold: number) => Promise<void>;
}) {
  // While the thumb moves, and until its save settles, it shows the draft; then the saved value.
  const [draft, setDraft] = useState<number>();
  const shown = draft ?? value;
  const labelId = `${id}-label`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-3">
        <Label id={labelId} className="shrink-0 whitespace-nowrap">
          Switch at
        </Label>
        <Slider
          id={id}
          aria-labelledby={labelId}
          min={THRESHOLD_MIN}
          max={THRESHOLD_MAX}
          step={1}
          value={[shown]}
          onValueChange={([v]) => setDraft(v)}
          onValueCommit={([v]) => {
            if (v === undefined || v === value) setDraft(undefined);
            else void save(v).finally(() => setDraft(undefined));
          }}
          className="max-w-xs flex-1"
        />
        <span className="w-9 shrink-0 text-end text-sm font-medium tabular-nums">{shown}%</span>
      </div>
      <p className="text-sm text-muted-foreground">
        Of any usage window, or a reached limit ({THRESHOLD_MIN}–{THRESHOLD_MAX}%).
      </p>
    </div>
  );
}

function OrderRow({
  provider,
  place,
  used,
  use,
  up,
  down,
}: {
  provider: ProviderSummary;
  place?: number;
  used: boolean;
  use: (on: boolean) => void;
  up?: () => void;
  down?: () => void;
}) {
  const id = useId();
  return (
    <li className="flex min-h-8 items-center gap-2 px-1 text-sm">
      <span className="w-4 text-end text-xs text-muted-foreground tabular-nums">{place ?? ""}</span>
      <Checkbox
        id={id}
        checked={used}
        onCheckedChange={(on) => use(on === true)}
        aria-label={`Use ${provider.name} automatically`}
      />
      <Label htmlFor={id} className="flex min-w-0 items-center gap-2 font-normal">
        <ColorDot color={provider.color} />
        <span className="truncate" title={provider.name}>
          {provider.name}
        </span>
      </Label>
      {used ? null : <span className="shrink-0 text-xs text-muted-foreground">Never used</span>}
      {used ? (
        <span className="ml-auto flex shrink-0 gap-0.5">
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={!up}
            onClick={up}
            aria-label={`Move ${provider.name} up`}
          >
            <ArrowUpIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={!down}
            onClick={down}
            aria-label={`Move ${provider.name} down`}
          >
            <ArrowDownIcon />
          </Button>
        </span>
      ) : null}
    </li>
  );
}
