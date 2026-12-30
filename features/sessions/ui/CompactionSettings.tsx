// Settings → Compaction (T-100): whether dev-hub compacts an agent's idle
// session before its prompt cache expires, after how long and from what size.
// Each change is saved at once through sessions.setIdleCompaction (P4).

import {
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Skeleton,
  Slider,
  Switch,
} from "@dev-hub/core/ui";
import { useState } from "react";
import {
  IDLE_MINUTES_MAX,
  IDLE_MINUTES_MIN,
  MIN_TOKENS_MAX,
  MIN_TOKENS_MIN,
  type IdleCompactionSettings,
} from "../idle-compaction.ts";
import { formatTokens } from "../usage.ts";
import { errorText } from "./data.ts";
import {
  loadIdleCompaction,
  setIdleCompaction,
  useIdleCompaction,
} from "./idle-compaction-data.ts";

/** The compaction page in Settings. */
export const COMPACTION_SETTINGS = "sessions.compaction";

const tokens = (n: number) => `${formatTokens(n)} tokens`;

export function CompactionSettings() {
  const load = useIdleCompaction();
  const [error, setError] = useState<string>();
  if (load.state === "loading") return <Skeleton className="h-16 w-full" />;
  if (load.state === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm">
        <p className="text-status-danger">Couldn't read the compaction settings: {load.message}</p>
        <Button variant="outline" size="sm" onClick={() => void loadIdleCompaction()}>
          Try again
        </Button>
      </div>
    );
  }
  const { settings } = load;
  const save = (patch: Partial<IdleCompactionSettings>) => {
    setError(undefined);
    return setIdleCompaction(patch).catch((e: unknown) => setError(errorText(e)));
  };
  return (
    <FieldGroup className="gap-5">
      <Field orientation="horizontal">
        <FieldContent>
          <FieldLabel htmlFor="idle-compaction">Compact idle agent sessions</FieldLabel>
          <FieldDescription>
            dev-hub agents' sessions (the lead's, rooms' and the recruiter's) keep their context in
            a prompt cache that expires after an hour. Compacting a long one before then makes its
            next turn cheaper; the summary can lose detail. It never compacts mid-turn, while a
            session waits for you, or an ordinary session.
          </FieldDescription>
        </FieldContent>
        <Switch
          id="idle-compaction"
          checked={settings.on}
          onCheckedChange={(on) => void save({ on })}
        />
      </Field>
      {settings.on ? (
        <>
          <SliderField
            id="idle-minutes"
            label="After idle for"
            value={settings.idleMinutes}
            min={IDLE_MINUTES_MIN}
            max={IDLE_MINUTES_MAX}
            step={5}
            show={(v) => `${v} min`}
            hint="5–55 min: under an hour, so the cache is still warm when it compacts."
            save={(idleMinutes) => save({ idleMinutes })}
          />
          <SliderField
            id="min-tokens"
            label="From a context of"
            value={settings.minTokens}
            min={MIN_TOKENS_MIN}
            max={MIN_TOKENS_MAX}
            step={10_000}
            show={tokens}
            hint="50k–1M, counted after the session's last turn. Smaller sessions are left as they are."
            save={(minTokens) => save({ minTokens })}
          />
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-status-danger">
          {error}
        </p>
      ) : null}
    </FieldGroup>
  );
}

/** A slider saved when the thumb is let go or a key moves it, showing its draft until then. */
function SliderField(props: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  show: (value: number) => string;
  hint: string;
  save: (value: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState<number>();
  const shown = draft ?? props.value;
  const labelId = `${props.id}-label`;
  return (
    <Field>
      <div className="flex items-center gap-3">
        <FieldLabel id={labelId} className="w-32 shrink-0">
          {props.label}
        </FieldLabel>
        <Slider
          id={props.id}
          aria-labelledby={labelId}
          aria-valuetext={props.show(shown)}
          min={props.min}
          max={props.max}
          step={props.step}
          value={[shown]}
          onValueChange={([v]) => setDraft(v)}
          onValueCommit={([v]) => {
            if (v === undefined || v === props.value) setDraft(undefined);
            else void props.save(v).finally(() => setDraft(undefined));
          }}
          className="max-w-xs flex-1"
        />
        <span className="w-24 shrink-0 text-end text-sm font-medium tabular-nums">
          {props.show(shown)}
        </span>
      </div>
      <FieldDescription>{props.hint}</FieldDescription>
    </Field>
  );
}
