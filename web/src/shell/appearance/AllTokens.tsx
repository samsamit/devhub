// "All tokens" (docs/specs/appearance.md 8.4): every colour token, folded
// until asked for, grouped and searchable. A row shows light and dark with
// auto or pinned, the contrast on the surface a text token sits on, a Fix
// when it doesn't read, and a reset back to auto.

import {
  COLOUR_TOKENS,
  type AppearanceMode,
  type ResolvedAppearance,
  type TokenOrigin,
} from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
} from "@dev-hub/core/ui";
import { ChevronRightIcon, SearchIcon } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { ColourPicker, ratioWords } from "./ColourPicker.tsx";
import { measureAll, tokenGroups, type Measured } from "./tokens.ts";

const MODES = ["light", "dark"] as const;

type OnSet = (mode: AppearanceMode, token: string, value: string | null) => void;

export function AllTokens({
  resolved,
  onSet,
  onReset,
  onDone,
}: {
  resolved: ResolvedAppearance;
  /** A token's value in one mode, or null for auto (stable: cells are memoised). */
  onSet: OnSet;
  /** A token back to auto in both modes, as one step. */
  onReset: (token: string) => void;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const groups = useMemo(() => tokenGroups(query), [query]);
  const count = groups.reduce((n, g) => n + g.tokens.length, 0);
  // Once per draft, and only while the section is open: 130 cells read from it.
  const measured = useMemo(() => (open ? measureAll(resolved) : null), [open, resolved]);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-3">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="self-start px-1">
          <ChevronRightIcon
            className={open ? "rotate-90 transition-transform" : "transition-transform"}
          />
          All tokens
          <span className="text-muted-foreground">
            ({COLOUR_TOKENS.length} colours, light and dark)
          </span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-4">
        <div className="relative max-w-sm">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search tokens"
            placeholder="Search tokens: muted, sidebar, code…"
            className="ps-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {count === 0 ? (
          <p className="text-sm text-muted-foreground">
            No token matches “{query}”. Try a group such as status or code.
          </p>
        ) : null}
        {groups.map((g) => (
          <section key={g.group} aria-label={g.label} className="flex flex-col gap-1.5">
            <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {g.label}
            </h4>
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {g.tokens.map((t) => {
                const pinned = MODES.some((m) => resolved[m].origin[t.name] === "set");
                return (
                  <li
                    key={t.name}
                    className="flex flex-col gap-2 p-2 @xl:flex-row @xl:items-center"
                  >
                    <div className="min-w-0 @xl:w-44 @xl:shrink-0">
                      <p className="truncate text-sm" title={t.label}>
                        {t.label}
                      </p>
                      <p
                        className="truncate font-mono text-xs text-muted-foreground"
                        title={t.name}
                      >
                        {t.name}
                        {t.seed ? " · seed" : ""}
                      </p>
                    </div>
                    <div className="flex min-w-0 flex-1 flex-wrap gap-2">
                      {MODES.map((mode) => {
                        const m = measured?.[mode].get(t.name);
                        const values = resolved[mode].values;
                        return (
                          <TokenCell
                            key={mode}
                            mode={mode}
                            token={t.name}
                            label={`${t.label} (${mode})`}
                            value={values[t.name] ?? null}
                            origin={resolved[mode].origin[t.name] ?? "default"}
                            measured={m}
                            surface={m ? (values[m.bg] ?? null) : null}
                            backdrop={values.background ?? null}
                            onSet={onSet}
                            onDone={onDone}
                          />
                        );
                      })}
                    </div>
                    {pinned ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="self-start @xl:self-center"
                        onClick={() => onReset(t.name)}
                      >
                        Reset<span className="sr-only"> {t.label} to auto</span>
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

const TokenCell = memo(function TokenCell({
  mode,
  token,
  label,
  value,
  origin,
  measured,
  surface,
  backdrop,
  onSet,
  onDone,
}: {
  mode: AppearanceMode;
  token: string;
  label: string;
  value: string | null;
  origin: TokenOrigin;
  measured: Measured | undefined;
  /** The surface it reads worst on, for the picker's own ratio. */
  surface: string | null;
  backdrop: string | null;
  onSet: OnSet;
  onDone: () => void;
}) {
  const fails = measured !== undefined && measured.ratio < measured.min;
  return (
    <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="w-8 shrink-0 text-xs text-muted-foreground">
          {mode === "light" ? "Light" : "Dark"}
        </span>
        <ColourPicker
          label={label}
          value={value}
          origin={origin}
          against={
            measured && surface
              ? {
                  name: measured.bg,
                  value: surface,
                  min: measured.min,
                  base: backdrop ?? undefined,
                }
              : undefined
          }
          onChange={(v) => onSet(mode, token, v)}
          onDone={onDone}
        />
      </div>
      {measured ? (
        <p className="flex flex-wrap items-center gap-1.5 ps-9.5 text-xs">
          <span className={fails ? "text-status-danger" : "text-muted-foreground"}>
            {ratioWords(measured.ratio, measured.min)} on {measured.bg}
          </span>
          {measured.fix ? (
            <Button variant="outline" size="xs" onClick={() => onSet(mode, token, measured.fix)}>
              Fix<span className="sr-only"> {label}</span>
            </Button>
          ) : fails ? (
            <span className="text-muted-foreground">
              No lightness reads here: change {measured.bg} instead.
            </span>
          ) : null}
        </p>
      ) : null}
    </div>
  );
});
