// One font choice in Settings → Appearance (docs/specs/appearance.md 4): the
// system's, one dev-hub ships, or one on this computer by name, with a
// sample in the font and, for an installed one, whether this computer has it.
// The list of the computer's fonts comes from queryLocalFonts where the
// browser has it. Composed from the kit; used only here.

import {
  BUNDLED_FONTS,
  FAMILY_PATTERN_SOURCE,
  fontFaces,
  fontStack,
  type Font,
} from "@dev-hub/core/client";
import {
  Button,
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@dev-hub/core/ui";
import { useEffect, useMemo, useState } from "react";
import {
  canvasMeasure,
  checkFamily,
  localFamilies,
  localFontsQuery,
  type FontCheck,
} from "./installed-fonts.ts";

const PATTERN = new RegExp(FAMILY_PATTERN_SOURCE);
const KIND_LABELS = { sans: "Sans serif", serif: "Serif", mono: "Monospace" } as const;

/** Every bundled font, while Settings shows: a draft previews one before it is saved. */
export function BundledFontFaces() {
  const css = useMemo(
    () =>
      fontFaces(
        BUNDLED_FONTS.map((f) => f.id),
        (face) => `url("/api/fonts/${face.key}.woff2")`,
      ),
    [],
  );
  return <style>{css}</style>;
}

const valueOf = (font: Font | null): string =>
  font === null ? "same" : font.kind === "bundled" ? `bundled:${font.id}` : font.kind;

const CHECK_WORDS: Record<FontCheck, string> = {
  installed: "Installed on this computer.",
  missing: "Not on this computer: shows in the fallback until it is.",
  unknown: "Can't check here whether this computer has it.",
};

export function FontPicker({
  label,
  kind,
  value,
  sameAs,
  onChange,
}: {
  label: string;
  /** Which system stack it falls back to. */
  kind: "sans" | "mono";
  /** The font chosen; null with `sameAs`: none of its own. */
  value: Font | null;
  /** Offers "Same as …" (the heading font follows the UI font). */
  sameAs?: string;
  onChange: (font: Font | null) => void;
}) {
  const [typing, setTyping] = useState<string | null>(null);
  const family = value?.kind === "installed" ? value.family : "";
  const shown = typing ?? family;
  const check = useMemo<FontCheck | null>(
    () => (value?.kind === "installed" ? checkFamily(value.family, canvasMeasure()) : null),
    [value],
  );
  const commit = () => {
    if (typing === null) return;
    const name = typing.trim();
    if (PATTERN.test(name)) {
      onChange({ kind: "installed", family: name });
      setTyping(null);
    } else if (name === "" && value?.kind !== "installed") {
      // Left empty: back to what was chosen before.
      setTyping(null);
    }
  };
  const invalid = typing !== null && typing.trim() !== "" && !PATTERN.test(typing.trim());
  const sample = value ? fontStack(value, kind) : undefined;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <Select
        value={typing !== null ? "installed" : valueOf(value)}
        onValueChange={(v) => {
          setTyping(null);
          if (v === "same") onChange(null);
          else if (v === "system") onChange({ kind: "system" });
          else if (v === "installed") setTyping(family);
          else onChange({ kind: "bundled", id: v.slice("bundled:".length) as never });
        }}
      >
        <SelectTrigger aria-label={label} className="w-full @md:w-72">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {sameAs ? <SelectItem value="same">Same as {sameAs}</SelectItem> : null}
          <SelectItem value="system">System font</SelectItem>
          {(["sans", "serif", "mono"] as const).map((k) => {
            const fonts = BUNDLED_FONTS.filter((f) => f.kind === k);
            return (
              <SelectGroup key={k}>
                <SelectLabel>{KIND_LABELS[k]}, shipped with dev-hub</SelectLabel>
                {fonts.map((f) => (
                  <SelectItem key={f.id} value={`bundled:${f.id}`}>
                    {f.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            );
          })}
          <SelectSeparator />
          <SelectItem value="installed">A font on this computer…</SelectItem>
        </SelectContent>
      </Select>
      {value?.kind === "installed" || typing !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={`${label}: family name`}
            placeholder="Family name, e.g. Menlo"
            className="h-8 w-full @md:w-56"
            value={shown}
            aria-invalid={invalid || undefined}
            onChange={(e) => setTyping(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
            }}
          />
          <LocalFonts
            onPick={(f) => {
              setTyping(null);
              onChange({ kind: "installed", family: f });
            }}
          />
        </div>
      ) : null}
      {invalid ? (
        <p className="text-xs text-status-danger">
          Letters, digits, spaces, dots, dashes and underscores only.
        </p>
      ) : check && typing === null ? (
        <p
          className={
            check === "missing" ? "text-xs text-status-warning" : "text-xs text-muted-foreground"
          }
        >
          {CHECK_WORDS[check]}
        </p>
      ) : null}
      <p className="truncate text-sm" style={{ fontFamily: sample }}>
        {kind === "mono" ? "const greeting = `hello`; // 0O 1lI" : "The quick brown fox, 0123"}
      </p>
    </div>
  );
}

/** "Choose from this computer": the computer's own list, where the browser can give it. */
function LocalFonts({ onPick }: { onPick: (family: string) => void }) {
  const query = localFontsQuery();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<string[] | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!open || list || !query) return;
    localFamilies(query, PATTERN)
      .then(setList)
      .catch(() => setError("The browser didn't allow reading this computer's fonts."));
  }, [open, list, query]);
  if (!query) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          Choose from this computer
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        {error ? (
          <p className="p-3 text-sm text-status-danger">{error}</p>
        ) : (
          <Command>
            <CommandInput placeholder="Search fonts…" />
            <CommandList>
              <CommandEmpty>{list ? "No font by that name." : "Reading fonts…"}</CommandEmpty>
              {(list ?? []).map((f) => (
                <CommandItem
                  key={f}
                  value={f}
                  onSelect={() => {
                    onPick(f);
                    setOpen(false);
                  }}
                >
                  <span className="truncate" style={{ fontFamily: `"${f}"` }}>
                    {f}
                  </span>
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  );
}
