// Settings → Appearance (docs/specs/appearance.md 8): presets as cards, the
// seeds and scalars first, a live preview of the draft in light and dark, and
// what it makes hard to read. Edits stay a draft (with undo and redo) until
// Save sends the whole document through hub.setAppearance; leaving with
// unsaved edits asks first (useUnsavedSettings).

import {
  COLOUR_TOKENS,
  contrastReport,
  DEFAULT_APPEARANCE,
  DENSITIES,
  describePair,
  newlyFailing,
  PRESETS,
  resolveAppearance,
  SCALAR_DEFAULTS,
  SHADOWS,
  useUnsavedSettings,
  type Appearance,
  type AppearanceMode,
  type PresetId,
  type ThemeMode,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  AlertTitle,
  Button,
  cn,
  Field,
  FieldDescription,
  FieldLabel,
  Skeleton,
  Slider,
  ToggleGroup,
  ToggleGroupItem,
} from "@dev-hub/core/ui";
import { DownloadIcon, Redo2Icon, TriangleAlertIcon, Undo2Icon, UploadIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AllTokens } from "./AllTokens.tsx";
import { BundledFontFaces, FontPicker } from "./FontPicker.tsx";
import { History, LastChange } from "./History.tsx";
import { exportJson, importJson } from "./history.ts";
import { ColourPicker, type Against } from "./ColourPicker.tsx";
import { fixFor } from "./tokens.ts";
import {
  draftOf,
  edit,
  isDirty,
  pickPreset,
  redo,
  setColour,
  setField,
  undo,
  type Draft,
} from "./draft.ts";
import { loadAppearance, saveAppearance, useSavedAppearance, type Saved } from "./data.ts";
import { Preview } from "./Preview.tsx";

/** The seeds Settings shows first, each with the surface its contrast is read on. */
const SEEDS: { token: string; label: string; against: (v: Values) => Against }[] = [
  {
    token: "primary",
    label: "Accent",
    against: (v) => ({ name: "the background", value: v.background!, min: 3 }),
  },
  {
    token: "background",
    label: "Background",
    against: (v) => ({ name: "the text", value: v.foreground!, min: 4.5 }),
  },
  {
    token: "foreground",
    label: "Text",
    against: (v) => ({ name: "the background", value: v.background!, min: 4.5 }),
  },
  {
    token: "sidebar",
    label: "Sidebar",
    against: (v) => ({ name: "its text", value: v["sidebar-foreground"]!, min: 4.5 }),
  },
];
type Values = Readonly<Record<string, string | null>>;

const MODE_LABELS: Record<ThemeMode, string> = { system: "System", light: "Light", dark: "Dark" };
const DENSITY_LABELS = { compact: "Compact", default: "Default", comfortable: "Comfortable" };
const SHADOW_LABELS = { none: "None", subtle: "Subtle", default: "Default", strong: "Strong" };

const NEUTRAL_REPORT = contrastReport(resolveAppearance());

/** The draft as a theme file, downloaded. */
function exportDraft(doc: Appearance) {
  const url = URL.createObjectURL(new Blob([exportJson(doc)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "dev-hub-appearance.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
const labelOf = (token: string) => COLOUR_TOKENS.find((t) => t.name === token)?.label ?? token;

export function AppearanceSettings() {
  const saved = useSavedAppearance();
  if (saved.state === "loading") return <Skeleton className="h-64 w-full" />;
  if (saved.state === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm">
        <p className="text-status-danger">Couldn't read the appearance: {saved.message}</p>
        <Button variant="outline" size="sm" onClick={() => void loadAppearance()}>
          Try again
        </Button>
      </div>
    );
  }
  return <Editor saved={saved} />;
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <Field className="flex flex-col gap-2 @md:flex-row @md:items-center">
      <div className="min-w-0 @md:w-36 @md:shrink-0">
        <FieldLabel className="text-sm">{label}</FieldLabel>
        {hint ? <FieldDescription className="text-xs">{hint}</FieldDescription> : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
    </Field>
  );
}

function Editor({ saved }: { saved: Saved }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(saved.appearance));
  // What the draft started from: dirty means edited since, not "differs from the latest".
  const [base, setBase] = useState({ revision: saved.revision, doc: saved.appearance });
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const dirty = isDirty(draft, base.doc);
  useUnsavedSettings(dirty);

  // A change saved elsewhere (another window, an agent) replaces an untouched draft.
  useEffect(() => {
    if (saved.revision === base.revision || dirty) return;
    setDraft(draftOf(saved.appearance));
    setBase({ revision: saved.revision, doc: saved.appearance });
  }, [saved.revision, saved.appearance, base.revision, dirty]);

  const doc = draft.doc;
  const resolved = useMemo(() => resolveAppearance(doc), [doc]);
  const failing = useMemo(() => newlyFailing(NEUTRAL_REPORT, contrastReport(resolved)), [resolved]);
  const change = (fn: (d: Appearance) => Appearance, key?: string) =>
    setDraft((d) => edit(d, fn, key));
  const stale = saved.revision !== base.revision;
  /** A drag is over: the next one is an undo step of its own. */
  const endRun = useCallback(() => setDraft((d) => ({ ...d, last: undefined })), []);
  // Stable, for All tokens' memoised cells.
  const setToken = useCallback(
    (mode: AppearanceMode, token: string, v: string | null) =>
      setDraft((d) => edit(d, (doc) => setColour(doc, mode, token, v), `${mode}.${token}`)),
    [],
  );
  const resetToken = useCallback(
    (token: string) =>
      setDraft((d) =>
        edit(d, (doc) => setColour(setColour(doc, "light", token, null), "dark", token, null)),
      ),
    [],
  );

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      const out = await saveAppearance(doc, base.revision);
      setDraft(draftOf(out.appearance));
      setBase({ revision: out.revision, doc: out.appearance });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const discard = () => {
    setDraft(draftOf(saved.appearance));
    setBase({ revision: saved.revision, doc: saved.appearance });
    setError(undefined);
  };

  return (
    // Laid out by its own width, not the window's: in Settings the page shares it (T-110).
    <div className="@container flex flex-col gap-5">
      <BundledFontFaces />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={draft.past.length === 0}
          onClick={() => setDraft(undo)}
        >
          <Undo2Icon />
          Undo
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={draft.future.length === 0}
          onClick={() => setDraft(redo)}
        >
          <Redo2Icon />
          Redo
        </Button>
        <span className="text-xs text-muted-foreground">
          {dirty ? "Unsaved changes: the preview shows them." : "Saved."}
        </span>
        <span className="ms-auto flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => exportDraft(doc)}>
            <DownloadIcon />
            Export
          </Button>
          <Button variant="outline" size="sm" asChild>
            {/* The input is hidden: the label shows its focus. */}
            <label className="focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
              <UploadIcon />
              Import
              <input
                type="file"
                accept="application/json,.json"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  void file.text().then((text) => {
                    const out = importJson(text);
                    if (out.ok) {
                      setError(undefined);
                      change(() => out.appearance);
                    } else setError(out.error);
                  });
                }}
              />
            </label>
          </Button>
        </span>
      </div>
      <LastChange
        revision={saved.revision}
        by={saved.by}
        at={saved.at}
        disabled={dirty}
        onError={setError}
      />

      <div className="flex flex-col gap-6 @2xl:flex-row">
        <div className="@container flex min-w-0 flex-1 flex-col gap-5">
          <section aria-labelledby="appearance-presets" className="flex flex-col gap-2">
            <h3 id="appearance-presets" className="text-sm font-semibold">
              Presets
            </h3>
            <Presets
              current={doc.preset}
              pinned={Object.keys(doc.light).length + Object.keys(doc.dark).length}
              onPick={(id) => change((d) => pickPreset(d, id))}
            />
          </section>

          <section aria-labelledby="appearance-basics" className="flex flex-col gap-4">
            <h3 id="appearance-basics" className="text-sm font-semibold">
              Basics
            </h3>
            <Row label="Mode">
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                aria-label="Mode"
                value={doc.mode}
                onValueChange={(m) => m && change((d) => setField(d, "mode", m as ThemeMode))}
              >
                {(["system", "light", "dark"] as const).map((m) => (
                  <ToggleGroupItem key={m} value={m}>
                    {MODE_LABELS[m]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Row>
            {SEEDS.map((seed) => (
              <Row key={seed.token} label={seed.label}>
                {(["light", "dark"] as const).map((mode) => (
                  <SeedPicker
                    key={mode}
                    mode={mode}
                    label={`${seed.label} (${mode})`}
                    value={resolved[mode].values[seed.token] ?? null}
                    origin={resolved[mode].origin[seed.token] ?? "default"}
                    against={seed.against(resolved[mode].values)}
                    onChange={(v) =>
                      change((d) => setColour(d, mode, seed.token, v), `${mode}.${seed.token}`)
                    }
                    onDone={endRun}
                  />
                ))}
              </Row>
            ))}
            <Row label="Code colours" hint="Syntax colours in code blocks.">
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                aria-label="Code colours"
                value={doc.codeColours ?? SCALAR_DEFAULTS.codeColours}
                onValueChange={(v) =>
                  v &&
                  change((d) =>
                    setField(d, "codeColours", v === "github" ? undefined : (v as "theme")),
                  )
                }
              >
                <ToggleGroupItem value="github">GitHub</ToggleGroupItem>
                <ToggleGroupItem value="theme">From the theme</ToggleGroupItem>
              </ToggleGroup>
            </Row>
            <Row label="UI font">
              <FontPicker
                label="UI font"
                kind="sans"
                value={doc.fontSans ?? { kind: "system" }}
                onChange={(f) =>
                  change((d) =>
                    setField(d, "fontSans", f?.kind === "system" ? undefined : (f ?? undefined)),
                  )
                }
              />
            </Row>
            <Row label="Code font">
              <FontPicker
                label="Code font"
                kind="mono"
                value={doc.fontMono ?? { kind: "system" }}
                onChange={(f) =>
                  change((d) =>
                    setField(d, "fontMono", f?.kind === "system" ? undefined : (f ?? undefined)),
                  )
                }
              />
            </Row>
            <Row label="Headings">
              <FontPicker
                label="Heading font"
                kind="sans"
                sameAs="the UI font"
                value={doc.fontHeading ?? null}
                onChange={(f) => change((d) => setField(d, "fontHeading", f ?? undefined))}
              />
            </Row>
            <Row label="Heading weight">
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                aria-label="Heading weight"
                value={String(resolved.scalars.headingWeight)}
                onValueChange={(v) =>
                  v &&
                  change((d) =>
                    setField(
                      d,
                      "headingWeight",
                      v === "600" ? undefined : (Number(v) as Appearance["headingWeight"]),
                    ),
                  )
                }
              >
                <ToggleGroupItem value="500">Medium</ToggleGroupItem>
                <ToggleGroupItem value="600">Semibold</ToggleGroupItem>
                <ToggleGroupItem value="700">Bold</ToggleGroupItem>
              </ToggleGroup>
            </Row>
            <Row label="Corner radius">
              <Slider
                aria-label="Corner radius"
                className="w-48"
                min={0}
                max={1.5}
                step={0.125}
                value={[resolved.scalars.radius]}
                onValueChange={([r]) =>
                  change(
                    (d) => setField(d, "radius", r === SCALAR_DEFAULTS.radius ? undefined : r),
                    "radius",
                  )
                }
                onValueCommit={endRun}
              />
              <span
                aria-hidden
                className="size-6 rounded-lg border border-border bg-muted"
                style={{ borderRadius: `${resolved.scalars.radius}rem` }}
              />
              <span className="font-mono text-xs text-muted-foreground">
                {resolved.scalars.radius}rem
              </span>
            </Row>
            <Row
              label="Text size"
              hint={
                doc.textSize === undefined
                  ? "Your browser's own size until you pick one."
                  : "Scales the whole window."
              }
            >
              <Slider
                aria-label="Text size"
                className="w-48"
                min={13}
                max={18}
                step={1}
                value={[resolved.scalars.textSize]}
                onValueChange={([s]) => change((d) => setField(d, "textSize", s), "textSize")}
                onValueCommit={endRun}
              />
              <span className="font-mono text-xs text-muted-foreground">
                {doc.textSize === undefined ? "browser's" : `${doc.textSize}px`}
              </span>
              {doc.textSize !== undefined ? (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => change((d) => setField(d, "textSize", undefined))}
                >
                  Use the browser's
                </Button>
              ) : null}
            </Row>
            <Row label="Density">
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                aria-label="Density"
                value={resolved.scalars.density}
                onValueChange={(v) =>
                  v &&
                  change((d) =>
                    setField(
                      d,
                      "density",
                      v === "default" ? undefined : (v as Appearance["density"]),
                    ),
                  )
                }
              >
                {DENSITIES.map((v) => (
                  <ToggleGroupItem key={v} value={v}>
                    {DENSITY_LABELS[v]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Row>
            <Row label="Shadows">
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                aria-label="Shadows"
                value={resolved.scalars.shadow}
                onValueChange={(v) =>
                  v &&
                  change((d) =>
                    setField(
                      d,
                      "shadow",
                      v === "default" ? undefined : (v as Appearance["shadow"]),
                    ),
                  )
                }
              >
                {SHADOWS.map((v) => (
                  <ToggleGroupItem key={v} value={v}>
                    {SHADOW_LABELS[v]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </Row>
          </section>

          <AllTokens resolved={resolved} onSet={setToken} onReset={resetToken} onDone={endRun} />
        </div>

        <aside className="flex min-w-0 flex-col gap-2 @2xl:sticky @2xl:top-0 @2xl:w-72 @2xl:shrink-0 @2xl:self-start @4xl:w-80">
          <h3 className="text-sm font-semibold">Preview</h3>
          <Preview resolved={resolved} />
        </aside>
      </div>

      <History revision={saved.revision} disabled={dirty} />

      {failing.length > 0 ? (
        <Alert>
          <TriangleAlertIcon className="text-status-warning" />
          <AlertTitle>
            {failing.length === 1 ? "1 pair is" : `${failing.length} pairs are`} hard to read (below
            WCAG AA)
          </AlertTitle>
          <AlertDescription>
            <ul className="list-disc ps-4">
              {failing.slice(0, 8).map((p) => {
                const fix = fixFor(resolved, p.mode, p.fg);
                return (
                  <li key={`${p.mode}:${p.fg}:${p.bg}`} className="py-0.5">
                    {describePair(p)}{" "}
                    {fix ? (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => change((d) => setColour(d, p.mode, p.fg, fix))}
                      >
                        Fix
                        <span className="sr-only">
                          {" "}
                          {labelOf(p.fg)} ({p.mode})
                        </span>
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            You can still save. An agent's change like this would be refused.
          </AlertDescription>
        </Alert>
      ) : null}
      {stale && dirty ? (
        <Alert>
          <TriangleAlertIcon className="text-status-warning" />
          <AlertTitle>The appearance changed elsewhere</AlertTitle>
          <AlertDescription>
            Saving now is refused. Discard to see the change, then edit again.
          </AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <ResetButton onReset={() => change(() => ({ ...DEFAULT_APPEARANCE }))} />
        <div className="ms-auto flex gap-2">
          <Button variant="outline" size="sm" disabled={!dirty || saving} onClick={discard}>
            Discard
          </Button>
          <Button size="sm" disabled={!dirty || saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function SeedPicker(props: {
  mode: AppearanceMode;
  label: string;
  value: string | null;
  origin: "default" | "preset" | "set" | "derived";
  against: Against;
  onChange: (v: string | null) => void;
  onDone: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 basis-44 items-center gap-1.5">
      <span className="w-8 shrink-0 text-xs text-muted-foreground">
        {props.mode === "light" ? "Light" : "Dark"}
      </span>
      <ColourPicker {...props} />
    </div>
  );
}

function Presets({
  current,
  pinned,
  onPick,
}: {
  current: PresetId;
  pinned: number;
  onPick: (id: PresetId) => void;
}) {
  const [asking, setAsking] = useState<PresetId | null>(null);
  const looks = useMemo(
    () =>
      PRESETS.map((p) => ({
        preset: p,
        resolved: resolveAppearance({ ...DEFAULT_APPEARANCE, preset: p.id }),
      })),
    [],
  );
  return (
    <>
      <div className="grid grid-cols-2 gap-2 @md:grid-cols-4">
        {looks.map(({ preset, resolved }) => (
          <button
            key={preset.id}
            type="button"
            aria-pressed={current === preset.id}
            title={preset.description}
            onClick={() =>
              pinned > 0 && current !== preset.id ? setAsking(preset.id) : onPick(preset.id)
            }
            className={cn(
              "flex flex-col gap-1.5 rounded-lg border border-border p-1.5 text-start text-xs outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
              current === preset.id && "border-primary ring-1 ring-primary",
            )}
          >
            <span aria-hidden className="flex h-10 overflow-hidden rounded-md border border-border">
              {(["light", "dark"] as const).map((mode) => {
                const v = resolved[mode].values;
                return (
                  <span
                    key={mode}
                    className="flex flex-1 items-end gap-1 p-1"
                    style={{ background: v.background ?? undefined }}
                  >
                    <span
                      className="h-full w-2 rounded-sm"
                      style={{ background: v.sidebar ?? undefined }}
                    />
                    <span
                      className="h-2.5 w-5 rounded-sm"
                      style={{ background: v.primary ?? undefined }}
                    />
                    <span
                      className="h-1 w-4 rounded-sm"
                      style={{ background: v.foreground ?? undefined }}
                    />
                  </span>
                );
              })}
            </span>
            <span className="font-medium">
              {preset.label}
              {current === preset.id ? <span className="sr-only"> (in use)</span> : null}
              <span className="sr-only">: {preset.description}</span>
            </span>
          </button>
        ))}
      </div>
      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Start over from this preset?</AlertDialogTitle>
            <AlertDialogDescription>
              The {pinned === 1 ? "colour" : `${pinned} colours`} you set go. Your mode, radius,
              text size and the rest stay. Undo brings them back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep my colours</AlertDialogCancel>
            <AlertDialogAction onClick={() => asking && onPick(asking)}>
              Use the preset
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function ResetButton({ onReset }: { onReset: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm">
          Reset to default
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reset the appearance?</AlertDialogTitle>
          <AlertDialogDescription>
            The draft goes back to dev-hub's own look: Neutral, following the computer's light or
            dark. Nothing changes until you save, and Undo brings your draft back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onReset}>Reset</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
