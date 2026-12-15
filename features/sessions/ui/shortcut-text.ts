// A shortcut as menu or tooltip text: "⇧⌘O" on macOS, "Ctrl+Shift+O" elsewhere.

import { formatShortcut, isMac } from "@dev-hub/core/client";

export const shortcutText = (keys: string) => formatShortcut(keys, isMac);
