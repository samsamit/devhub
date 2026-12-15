// The permission mode of a session (or of the one about to start), in the
// composer's bottom bar. Shown directly, since it decides what Claude does
// without asking; the risky modes carry a status tone and take a confirmation.
// Typing on the closed picker changes nothing (select-keys.ts), and each
// change, Shift+Tab's included, is announced to screen readers.

import {
  Button,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  cn,
} from "@dev-hub/core/ui";
import { ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MODE_INFO, PERMISSION_MODES, isRisky, type PermissionMode } from "./permission-mode.ts";
import { ignoreTypeahead } from "./select-keys.ts";

const tone: Partial<Record<PermissionMode, string>> = {
  bypassPermissions: "bg-status-danger-soft text-status-danger",
  dontAsk: "bg-status-warning-soft text-status-warning",
};
const textTone: Partial<Record<PermissionMode, string>> = {
  bypassPermissions: "text-status-danger",
  dontAsk: "text-status-warning",
};

export function PermissionPicker({
  mode,
  onChange,
  disabled = false,
}: {
  mode: PermissionMode;
  onChange: (mode: PermissionMode) => void;
  disabled?: boolean;
}) {
  // A risky mode waiting for the user's confirmation.
  const [confirming, setConfirmingState] = useState<PermissionMode | null>(null);
  const asking = useRef(false);
  const setConfirming = (next: PermissionMode | null) => {
    asking.current = next !== null;
    setConfirmingState(next);
  };
  const pick = (next: string) => {
    const chosen = PERMISSION_MODES.find((m) => m === next);
    if (!chosen || chosen === mode) return;
    if (isRisky(chosen)) setConfirming(chosen);
    else onChange(chosen);
  };
  const Icon = isRisky(mode) ? ShieldAlertIcon : ShieldCheckIcon;
  // Said once the mode changes, not on mount.
  const [announced, setAnnounced] = useState("");
  const shown = useRef(mode);
  useEffect(() => {
    if (shown.current === mode) return;
    shown.current = mode;
    setAnnounced(`Permission mode: ${MODE_INFO[mode].label}`);
  }, [mode]);

  return (
    <Popover open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
      <Select value={mode} onValueChange={pick} disabled={disabled}>
        <PopoverAnchor asChild>
          <SelectTrigger
            size="sm"
            aria-label="Permission mode"
            title={`${MODE_INFO[mode].label}: ${MODE_INFO[mode].detail} Shift+Tab in the message box cycles modes.`}
            onKeyDown={ignoreTypeahead}
            className={cn("h-6 max-w-44 border-0 px-2 text-xs shadow-none", tone[mode])}
          >
            <Icon aria-hidden />
            <SelectValue>{MODE_INFO[mode].label}</SelectValue>
          </SelectTrigger>
        </PopoverAnchor>
        <SelectContent
          position="popper"
          align="start"
          // Picking a risky mode moves focus to its confirmation, not back to the trigger.
          onCloseAutoFocus={(event) => {
            if (asking.current) event.preventDefault();
          }}
        >
          <SelectGroup>
            <SelectLabel>What Claude may do without asking</SelectLabel>
            {PERMISSION_MODES.map((m) => (
              <SelectItem key={m} value={m}>
                <span className="flex min-w-0 flex-col">
                  <span className={cn(isRisky(m) && "font-medium", textTone[m])}>
                    {MODE_INFO[m].label}
                    {m === "default" ? " (default)" : ""}
                  </span>
                  <span className="text-xs text-muted-foreground">{MODE_INFO[m].detail}</span>
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      <PopoverContent
        align="start"
        side="top"
        className="w-72"
        // The closing menu hands focus around; only a click outside or Esc cancels.
        onFocusOutside={(event) => event.preventDefault()}
      >
        {confirming ? (
          <>
            <PopoverHeader>
              <PopoverTitle>Switch to {MODE_INFO[confirming].label}?</PopoverTitle>
              <PopoverDescription>
                {confirming === "bypassPermissions"
                  ? "Claude will run every tool call, commands and edits included, without asking you first."
                  : "Claude will never ask you: anything not pre-allowed in your settings is refused."}
              </PopoverDescription>
            </PopoverHeader>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  onChange(confirming);
                  setConfirming(null);
                }}
              >
                Switch
              </Button>
            </div>
          </>
        ) : null}
      </PopoverContent>
      <span aria-live="polite" className="sr-only">
        {announced}
      </span>
    </Popover>
  );
}
