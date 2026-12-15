// The session's provider, in the composer beside the model (docs/specs/
// providers.md 4, 7): its colour and name, opening a menu to move the session
// to another provider once there are two. A provider on another config folder
// is listed off, with why and what would allow it; one that doesn't offer the
// session's model asks which model. Switching waits for the turn to end. Each
// option shows its fullest usage window with its reset, and how old the
// figures are beside the provider's name (LOCAL-67).

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  InputGroupButton,
} from "@dev-hub/core/ui";
import { openSettings } from "@dev-hub/core/client";
import { SettingsIcon } from "lucide-react";
import type { SessionSummary } from "../chat.ts";
import { PROVIDERS_SETTINGS } from "./Account.tsx";
import { ColorDot } from "./ProviderNote.tsx";
import { moveSession, useAllProviders, useNow, useProvidersLoad } from "./providers-data.ts";
import { fullestRow, pickerChoices, usageEmpty } from "./providers-view.ts";
import { UsageAge, UsageBar } from "./UsageBars.tsx";
import type { ProviderSummary } from "../providers.ts";

/** A provider's fullest window under its name, or why it has none. */
function Fullest({ provider, now }: { provider: ProviderSummary; now: number }) {
  const row = fullestRow(provider, now);
  return row ? (
    <UsageBar row={row} />
  ) : (
    <span className="text-xs text-muted-foreground">{usageEmpty(provider)}</span>
  );
}

export function ProviderPicker({
  session,
  working,
  act,
}: {
  session: SessionSummary;
  /** A turn runs or waits: the switch is offered once it ends. */
  working: boolean;
  act: (run: () => Promise<unknown>) => void;
}) {
  useProvidersLoad();
  const providers = useAllProviders();
  const now = useNow();
  if (providers.length < 2) return null;
  const { current, choices } = pickerChoices(session, providers);
  if (!current) return null;
  const move = (id: string, model?: string | null) => act(() => moveSession(session.id, id, model));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <InputGroupButton
          size="xs"
          aria-label={`Provider: ${current.name}. Move the session to another provider`}
          className="min-w-0 max-w-40 text-xs"
        >
          <ColorDot color={current.color} />
          <span className="truncate">{current.name}</span>
        </InputGroupButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-80">
        <DropdownMenuLabel>
          {working ? "Switch when this turn ends" : "This session runs on"}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={current.id} onValueChange={(id) => move(id)}>
          {choices.map(({ provider, refusal, asksModel }) =>
            asksModel && !refusal && provider.id !== current.id ? (
              <DropdownMenuSub key={provider.id}>
                <DropdownMenuSubTrigger disabled={working} className="items-start gap-2">
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex items-center gap-2">
                      <ColorDot color={provider.color} />
                      <span className="truncate">{provider.name}</span>
                      <span className="ml-auto flex shrink-0 gap-2 text-xs text-muted-foreground">
                        <UsageAge provider={provider} now={now} className="shrink-0" />
                        Pick a model
                      </span>
                    </span>
                    <Fullest provider={provider} now={now} />
                  </span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                    {provider.name} doesn't offer {session.model}
                  </DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => move(provider.id, null)}>
                    {provider.name}'s default
                  </DropdownMenuItem>
                  {(provider.models ?? [])
                    .filter((m) => m.value !== "default")
                    .map((m) => (
                      <DropdownMenuItem key={m.value} onSelect={() => move(provider.id, m.value)}>
                        {m.displayName}
                      </DropdownMenuItem>
                    ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : (
              <DropdownMenuRadioItem
                key={provider.id}
                value={provider.id}
                disabled={working || refusal !== undefined}
                className="items-start"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex items-center gap-2">
                    <ColorDot color={provider.color} />
                    <span className="truncate">{provider.name}</span>
                    <UsageAge provider={provider} now={now} />
                  </span>
                  <Fullest provider={provider} now={now} />
                  {refusal ? (
                    <span className="text-xs whitespace-normal text-muted-foreground">
                      {refusal}
                    </span>
                  ) : null}
                </span>
              </DropdownMenuRadioItem>
            ),
          )}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openSettings(PROVIDERS_SETTINGS)}>
          <SettingsIcon />
          Manage providers…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
