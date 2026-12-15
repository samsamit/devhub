// One colour token's picker (docs/specs/appearance.md 8.5): a swatch that
// opens L, C and H sliders, a field taking any CSS colour form, the contrast
// against the surface it sits on, and a way back to auto. Composed from the
// kit (Popover, Slider, Input, Button); used only by Settings → Appearance.

import {
  contrast,
  formatColour,
  parseColour,
  type Oklch,
  type TokenOrigin,
} from "@dev-hub/core/client";
import {
  Button,
  cn,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Slider,
} from "@dev-hub/core/ui";
import { PipetteIcon } from "lucide-react";
import { useId, useState } from "react";

/** The browser's EyeDropper (Chromium), where it has one. */
type EyeDropperClass = new () => { open: () => Promise<{ sRGBHex: string }> };
const eyeDropper =
  typeof window !== "undefined"
    ? (window as unknown as { EyeDropper?: EyeDropperClass }).EyeDropper
    : undefined;

/** The surface a colour is read on; `base`, the mode's background under a translucent one. */
export type Against = { name: string; value: string; min: number; base?: string };

/** A ratio as Settings words it, never colour alone. */
export function ratioWords(ratio: number, min: number): string {
  const level = ratio >= 7 ? "AAA" : ratio >= min ? "AA" : "below AA";
  return `${ratio.toFixed(1)}:1 ${level}`;
}

export function Swatch({ value, className }: { value: string | null; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-4 shrink-0 rounded-sm border border-border", className)}
      style={{ background: value ?? "transparent" }}
    />
  );
}

export function ColourPicker({
  label,
  value,
  origin,
  against,
  onChange,
  onDone,
}: {
  /** What the token is called, e.g. "Accent (light)". */
  label: string;
  /** Its resolved value now (null: the browser's own). */
  value: string | null;
  origin: TokenOrigin;
  /** The surface it sits on, to show contrast while picking. */
  against?: Against;
  /** A new value, or null to unpin (back to auto). */
  onChange: (value: string | null) => void;
  /** The picker closed: the run of changes it made is over. */
  onDone?: () => void;
}) {
  const id = useId();
  const parsed = (value && parseColour(value)) || { l: 0.5, c: 0, h: 0, alpha: 1 };
  const [text, setText] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const set = (next: Partial<Oklch>) => onChange(formatColour({ ...parsed, ...next }));
  const ratio =
    against && value
      ? contrast(
          parseColour(value)!,
          parseColour(against.value)!,
          against.base ? parseColour(against.base)! : undefined,
        )
      : undefined;
  const pinned = origin === "set";
  const commitText = () => {
    if (text === null) return;
    if (parseColour(text)) {
      onChange(text);
      setText(null);
      setBad(false);
    } else setBad(true);
  };
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) {
          setText(null);
          setBad(false);
          onDone?.();
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="w-full min-w-0 shrink justify-start gap-2 overflow-hidden font-normal"
        >
          <Swatch value={value} />
          <span className="truncate font-mono text-xs">{value ?? "browser default"}</span>
          <span className="ms-auto text-xs text-muted-foreground">
            {pinned ? "pinned" : "auto"}
          </span>
          <span className="sr-only">: {label}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="flex w-72 flex-col gap-3" align="start">
        <div className="flex items-center gap-2">
          <Swatch value={value} className="size-8" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{label}</p>
            {ratio !== undefined && against ? (
              <p
                className={cn(
                  "text-xs",
                  ratio >= against.min ? "text-muted-foreground" : "text-status-danger",
                )}
              >
                {ratioWords(ratio, against.min)} on {against.name}
              </p>
            ) : null}
          </div>
        </div>
        {(
          [
            ["Lightness", "l", 0, 1, 0.005],
            ["Chroma", "c", 0, 0.37, 0.002],
            ["Hue", "h", 0, 360, 1],
          ] as const
        ).map(([name, key, min, max, step]) => (
          <div key={key} className="flex flex-col gap-1.5">
            <div className="flex justify-between text-xs">
              <span id={`${id}-${key}`}>{name}</span>
              <span className="font-mono text-muted-foreground">
                {key === "h" ? Math.round(parsed[key]) : parsed[key].toFixed(3)}
              </span>
            </div>
            <Slider
              aria-labelledby={`${id}-${key}`}
              min={min}
              max={max}
              step={step}
              value={[parsed[key]]}
              onValueChange={([v]) => set({ [key]: v })}
            />
          </div>
        ))}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-text`} className="text-xs">
            Value (oklch, hex, rgb or hsl)
          </Label>
          <Input
            id={`${id}-text`}
            className="h-8 font-mono text-xs"
            value={text ?? value ?? ""}
            aria-invalid={bad || undefined}
            onChange={(e) => {
              setText(e.target.value);
              setBad(false);
            }}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitText();
            }}
          />
          {bad ? <p className="text-xs text-status-danger">Not a colour dev-hub reads.</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {eyeDropper ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void new eyeDropper()
                  .open()
                  .then((r) => onChange(r.sRGBHex))
                  // Cancelled (Esc) or refused: the colour stays as it was.
                  .catch(() => {});
              }}
            >
              <PipetteIcon />
              Pick from the screen
            </Button>
          ) : null}
          {pinned ? (
            <Button variant="outline" size="sm" onClick={() => onChange(null)}>
              Back to auto
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
