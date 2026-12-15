// Settings' Features page: every installed feature with its switch, applied
// at once (its UI comes or goes through the `hub.features` event) and saved
// as the user's choice over the default list. No switch asks for a restart.

import { callVerb, listenToHub, type FeatureSwitch } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Skeleton,
  Spinner,
  Switch,
} from "@dev-hub/core/ui";
import { RotateCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; features: FeatureSwitch[] };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function FeatureSwitches() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const reads = useRef(0);

  const load = useCallback(() => {
    setState({ status: "loading" });
    callVerb<{ features: FeatureSwitch[] }>("hub.installedFeatures", {}).then(
      ({ features }) => setState({ status: "ready", features }),
      (error: unknown) => setState({ status: "error", message: message(error) }),
    );
  }, []);
  useEffect(load, [load]);
  // A switch from elsewhere (another window, the CLI) shows here too, without the skeleton.
  useEffect(
    () =>
      listenToHub({
        onEvent: (event) => {
          if (event.type !== "hub.features") return;
          const asked = ++reads.current;
          callVerb<{ features: FeatureSwitch[] }>("hub.installedFeatures", {}).then(
            // Only the latest read counts: an older answer may land after a newer one.
            ({ features }) => asked === reads.current && setState({ status: "ready", features }),
            () => {}, // The list shown stays; the next change or opening reads it again.
          );
        },
      }),
    [],
  );

  if (state.status === "loading") {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-4" aria-label="Loading features">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="destructive">
          <AlertTitle>Can't load the features</AlertTitle>
          <AlertDescription>
            <p>{state.message}</p>
            <Button variant="outline" size="sm" onClick={load}>
              <RotateCwIcon />
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const { features } = state;
  const toggle = async (name: string, on: boolean) => {
    setBusy(name);
    setFailed(null);
    try {
      const out = await callVerb<{ features: FeatureSwitch[] }>("hub.setFeature", { name, on });
      reads.current += 1; // Newer than any list read before it.
      setState({ status: "ready", features: out.features });
    } catch (error) {
      setFailed(message(error));
    } finally {
      setBusy(null);
    }
  };
  // "Needs …" names features in the list's order.
  const order = (names: string[]) =>
    names.toSorted(
      (a, b) => features.findIndex((f) => f.name === a) - features.findIndex((f) => f.name === b),
    );

  return (
    <div className="flex flex-col gap-4">
      {failed && (
        <Alert variant="destructive">
          <AlertTitle>Couldn't switch it</AlertTitle>
          <AlertDescription>{failed}</AlertDescription>
        </Alert>
      )}
      <FieldGroup className="gap-5">
        {features.map((feature) => {
          const neededBy = features.filter((f) => f.enabled && f.requires.includes(feature.name));
          const locked = feature.enabled && neededBy.length > 0;
          const id = `feature-${feature.name}`;
          return (
            <Field key={feature.name} orientation="horizontal">
              <FieldContent className="min-w-0">
                <FieldLabel htmlFor={id}>{title(feature.name)}</FieldLabel>
                <FieldDescription className="line-clamp-2" title={feature.summary}>
                  {feature.summary}
                </FieldDescription>
                {busy === feature.name ? (
                  // Switching off can wait for running turns to finish.
                  <p
                    role="status"
                    className="flex items-center gap-1.5 text-xs text-muted-foreground"
                  >
                    <Spinner className="size-3" />
                    Applying…
                  </p>
                ) : (
                  <Needs requires={order(feature.requires)} neededBy={locked ? neededBy : []} />
                )}
              </FieldContent>
              <Switch
                id={id}
                checked={feature.enabled}
                disabled={locked || busy !== null}
                onCheckedChange={(on) => void toggle(feature.name, on)}
              />
            </Field>
          );
        })}
      </FieldGroup>
    </div>
  );
}

/** A feature's name as Settings shows it: "harness" is "Harness". */
const title = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
const titles = (names: string[]) => names.map(title).join(", ");

function Needs({ requires, neededBy }: { requires: string[]; neededBy: FeatureSwitch[] }) {
  const parts = [
    requires.length > 0 && `Needs ${titles(requires)}.`,
    neededBy.length > 0 &&
      `Needed by ${titles(neededBy.map((f) => f.name))}: turn ${neededBy.length > 1 ? "those" : "that"} off first.`,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return <p className="text-xs text-muted-foreground">{parts.join(" ")}</p>;
}
