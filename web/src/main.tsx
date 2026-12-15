import {
  followAppearance,
  layoutStore,
  startAppearance,
  syncBrowserHistory,
} from "@dev-hub/core/client";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { boot } from "./boot.tsx";
import { dropRemovedViews, followFeatureUis, loadShellUi, shellUi } from "./features.ts";
import { BootError } from "./shell/BootError.tsx";
import "./index.css";

// Light or dark (docs/specs/appearance.md 6): the theme switches on the `.dark`
// class (core/ui/theme.css), set from the appearance's mode, which the head's
// /api/appearance.css names; system mode follows prefers-color-scheme.
startAppearance();

const root = createRoot(document.getElementById("root")!);
async function startApp() {
  // The features the server runs (the user's enabled list) register their UI first.
  await loadShellUi();
  // The browser's back and forward step the focused pane (docs/specs/pane-history.md).
  syncBrowserHistory();
  // A saved layout may hold a view this build moved into Settings: close it.
  dropRemovedViews();
  // A first visit (no saved layout) opens an enabled feature's start view in the center.
  layoutStore.openStartView(shellUi.startView);
  // Features switched on or off in Settings add or drop their UI from then on.
  followFeatureUis();
  // Every appearance change applies here at once, whoever made it.
  followAppearance();
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

try {
  // Only a paired browser gets the app (ADR 0006).
  await boot(root, { startApp });
} catch (error) {
  root.render(<BootError message={error instanceof Error ? error.message : String(error)} />);
}
