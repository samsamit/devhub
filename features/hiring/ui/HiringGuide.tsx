// Settings → Agents → Hiring guide: the rules the recruiter always has loaded
// (hiring.guide). The person edits them here (hiring.setGuide, theirs alone);
// empty puts dev-hub's default back. The recruiter gets a saved edit before
// its next turn.

import { callVerb, errorText, listenToHub, useUnsavedSettings } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldDescription,
  FieldLabel,
  Skeleton,
  Spinner,
  Textarea,
} from "@dev-hub/core/ui";
import { useCallback, useEffect, useState } from "react";

type Guide = { text: string; custom: boolean };
type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; guide: Guide };

export function HiringGuide() {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const reload = useCallback(() => {
    setLoad({ state: "loading" });
    callVerb<Guide>("hiring.guide", {}).then(
      (guide) => setLoad({ state: "ready", guide }),
      (e: unknown) => setLoad({ state: "error", message: errorText(e) }),
    );
  }, []);
  useEffect(() => {
    reload();
    return listenToHub({
      onEvent: (event) => {
        if (event.type !== "hiring.guideChanged") return;
        const { text, custom } = event as unknown as Guide;
        setLoad({ state: "ready", guide: { text, custom } });
      },
      onReconnect: reload,
    });
  }, [reload]);
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-label="Loading the hiring guide">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load the hiring guide</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          <span>{load.message}</span>
          <Button variant="outline" size="sm" onClick={reload}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return <GuideEditor guide={load.guide} onSaved={(guide) => setLoad({ state: "ready", guide })} />;
}

function GuideEditor({ guide, onSaved }: { guide: Guide; onSaved: (guide: Guide) => void }) {
  const [draft, setDraft] = useState(guide.text);
  const [base, setBase] = useState(guide);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = draft !== base.text;
  useUnsavedSettings(dirty);
  useEffect(() => {
    if (!dirty) {
      setDraft(guide.text);
      setBase(guide);
    }
  }, [guide, dirty]);

  const save = (text: string) => {
    setSaving(true);
    setError(undefined);
    callVerb<Guide>("hiring.setGuide", { text }).then(
      (saved) => {
        setSaving(false);
        setBase(saved);
        setDraft(saved.text);
        onSaved(saved);
      },
      (e: unknown) => {
        setSaving(false);
        setError(errorText(e));
      },
    );
  };
  return (
    <div className="flex flex-col gap-4">
      <Field>
        <FieldLabel htmlFor="hiring-guide">The guide</FieldLabel>
        <Textarea
          id="hiring-guide"
          className="min-h-80 font-mono"
          value={draft}
          maxLength={20_000}
          onChange={(e) => setDraft(e.target.value)}
        />
        <FieldDescription>
          {base.custom ? "Your own guide." : "dev-hub's default guide."} The recruiter follows it
          for every candidate and gets your changes before its next turn.
        </FieldDescription>
      </Field>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't save the guide</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => save(draft)} disabled={!dirty || saving}>
          {saving && <Spinner />}
          Save
        </Button>
        <Button variant="outline" onClick={() => setDraft(base.text)} disabled={!dirty || saving}>
          Discard changes
        </Button>
        <Button variant="ghost" onClick={() => save("")} disabled={!base.custom || saving}>
          Reset to default
        </Button>
      </div>
    </div>
  );
}
