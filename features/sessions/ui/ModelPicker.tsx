// The model and effort of a session (or of the one about to start): one
// button in the composer's bottom bar names both as they are in use (e.g.
// "Opus 5.5 · High", model-choice.ts) and opens a menu to change them. Models
// come from Claude Code (sessions.commands); the first row of each list goes
// back to the user's own Claude Code setting.

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InputGroupButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@dev-hub/core/ui";
import { focusPane, observable, type PaneId } from "@dev-hub/core/client";
import { SlidersHorizontalIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EFFORTS } from "../chat.ts";
import { loadCatalog, useApplied, useCatalog, type Effort, type ModelOption } from "./data.ts";
import {
  choiceLabels,
  effortLabel,
  modelName,
  rowName,
  SET_BY_CLAUDE_CODE,
} from "./model-choice.ts";

/** A keyboard command asking the picker in `pane` to open its model or effort list. */
export const pickerRequest = observable<{ pane: PaneId; which: "model" | "effort" } | null>(null);

/** Radio values can't be null: the user's own Claude Code setting stands in as this. */
const OWN = "default";

export type ModelChoice = { model: string | null; effort: Effort | null };

export function ModelPicker({
  projectId,
  model,
  effort,
  onChange,
  disabled = false,
  note,
  whose,
  pane,
  session,
}: ModelChoice & {
  projectId: string;
  /** The running session it configures, asked what it runs on. */
  session?: Parameters<typeof useApplied>[0];
  /** The pane it is in, so the "Choose model" and "Choose effort" commands can open it. */
  pane?: PaneId;
  onChange: (patch: Partial<ModelChoice>) => void;
  disabled?: boolean;
  /** Said at the top of the menu, e.g. "Applies from the next turn". */
  note?: string;
  /** Whose it is, where that isn't plain from the view: "critic", "The lead". */
  whose?: string;
}) {
  const load = useCatalog(projectId);
  const catalog = load.state === "ready" ? load.catalog : undefined;
  const models: ModelOption[] = catalog?.models ?? [];
  // Claude Code lists its own pick as a model named "default".
  const listed = models.filter((m) => m.value !== OWN);
  const current =
    model === null
      ? (models.find((m) => m.value === OWN) ??
        models.find((m) => m.resolvedModel === catalog?.defaults.model))
      : models.find((m) => m.value === model);
  // Unknown until the catalog is in, or for a model it doesn't list: every level, unless
  // Claude Code's own model is known to take none.
  const efforts = current
    ? current.efforts
    : catalog && model === null && catalog.defaults.effort === null
      ? []
      : EFFORTS;
  const showEffort = efforts.length > 0 || effort !== null;

  const applied = useApplied(session);
  const labels = choiceLabels({ model, effort }, catalog, applied);
  const own = choiceLabels({ model: null, effort: null }, catalog);
  const ownEffort = choiceLabels({ model, effort: null }, catalog).effort;
  const short = labels.model ?? (load.state === "error" ? "Model" : "Model…");
  const text = labels.effort ? `${short} · ${labels.effort}` : short;

  const what = whose ? `${whose}'s model and effort` : "Model and effort";

  const [open, setOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  // Which list a command asked for: focused once the menu is up.
  const focusOn = useRef<"model" | "effort" | null>(null);
  // Opened by a command: closing goes back to the message box, not the button.
  const fromCommand = useRef(false);

  useEffect(() => {
    if (!pane) return;
    return pickerRequest.subscribe(() => {
      const request = pickerRequest.get();
      if (request?.pane !== pane) return;
      pickerRequest.set(null);
      fromCommand.current = true;
      focusOn.current = request.which;
      setOpen(true);
    });
  }, [pane]);

  // The list as it is now: the user's `claude` may have been updated since it was read.
  useEffect(() => {
    if (open && projectId) loadCatalog(projectId).catch(() => {});
  }, [open, projectId]);

  useEffect(() => {
    if (!open || !focusOn.current) return;
    const which = focusOn.current;
    focusOn.current = null;
    // After the menu's own entry focus: the chosen row of the list asked for.
    const frame = requestAnimationFrame(() => {
      const rows = content.current?.querySelectorAll<HTMLElement>(`[data-list="${which}"]`);
      const row = [...(rows ?? [])].find((r) => r.dataset.state === "checked") ?? rows?.[0];
      row?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <InputGroupButton
              size="xs"
              aria-label={`${what}: ${labels.detail.join(". ") || short}`}
              className="min-w-0 max-w-48 text-xs"
            >
              <SlidersHorizontalIcon />
              <span className="truncate">{text}</span>
            </InputGroupButton>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent className="flex flex-col items-start">
          {(whose || labels.detail.length === 0) && <span>{what}</span>}
          {labels.detail.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        ref={content}
        side="top"
        align="start"
        className="w-72"
        onCloseAutoFocus={(event) => {
          if (!fromCommand.current || !pane) return;
          fromCommand.current = false;
          event.preventDefault();
          focusPane(pane);
        }}
      >
        {whose || note ? (
          <DropdownMenuLabel className="flex flex-col text-xs font-normal text-muted-foreground">
            {whose && <span className="text-foreground">{what}</span>}
            {note && <span>{note}</span>}
          </DropdownMenuLabel>
        ) : null}
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {load.state === "error"
              ? `Couldn't list models: ${load.message}`
              : load.state === "loading"
                ? "Loading models…"
                : "Model"}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={model ?? OWN}
            onValueChange={(v) => onChange({ model: v === OWN ? null : v })}
          >
            <DropdownMenuRadioItem value={OWN} data-list="model">
              <Row name={own.model ?? SET_BY_CLAUDE_CODE} detail="Your Claude Code setting" />
            </DropdownMenuRadioItem>
            {listed.map((m) => (
              <DropdownMenuRadioItem key={m.value} value={m.value} data-list="model">
                <Row name={rowName(m)} detail={m.description} />
              </DropdownMenuRadioItem>
            ))}
            {model !== null && catalog && !listed.some((m) => m.value === model) ? (
              <DropdownMenuRadioItem value={model} data-list="model">
                <Row name={modelName(model)} detail="Set for this session" />
              </DropdownMenuRadioItem>
            ) : null}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {showEffort ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Effort</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={effort ?? OWN}
                onValueChange={(v) => onChange({ effort: v === OWN ? null : (v as Effort) })}
              >
                <DropdownMenuRadioItem value={OWN} data-list="effort">
                  <Row
                    name={ownEffort ?? SET_BY_CLAUDE_CODE}
                    detail={
                      ownEffort ? "Your Claude Code setting" : "Claude Code picks for this model"
                    }
                  />
                </DropdownMenuRadioItem>
                {EFFORTS.filter((e) => efforts.includes(e) || e === effort).map((e) => (
                  <DropdownMenuRadioItem key={e} value={e} data-list="effort">
                    {effortLabel(e)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Row({ name, detail }: { name: string; detail: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span>{name}</span>
      <span className="truncate text-xs text-muted-foreground">{detail}</span>
    </span>
  );
}
