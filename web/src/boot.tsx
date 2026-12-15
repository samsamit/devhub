// Start-up's one decision (ADR 0006): dev-hub answers only a paired browser.
// A pairing link from the terminal pairs this one; an unpaired browser gets
// the pairing screen and nothing else, and so does a paired one the server
// stops knowing (its key file removed).

import { isPaired, onUnpaired, pairFromLink } from "@dev-hub/core/client";
import { StrictMode, type ReactNode } from "react";
import { Pairing } from "./shell/Pairing.tsx";

type Root = { render: (node: ReactNode) => void };

export type BootDeps = {
  pairFromLink: () => Promise<"paired" | "spent" | undefined>;
  isPaired: () => Promise<boolean>;
  onUnpaired: (listener: () => void) => () => void;
  /** Loads the shell's UI and renders the app. */
  startApp: () => Promise<void>;
};

export async function boot(root: Root, deps: Partial<BootDeps> & Pick<BootDeps, "startApp">) {
  const { startApp, ...rest } = deps;
  const d = { pairFromLink, isPaired, onUnpaired, ...rest };
  const pairing = (spent: boolean) =>
    root.render(
      <StrictMode>
        <Pairing spent={spent} />
      </StrictMode>,
    );
  const link = await d.pairFromLink();
  if (!(await d.isPaired())) return pairing(link === "spent");
  d.onUnpaired(() => pairing(false));
  await startApp();
}
