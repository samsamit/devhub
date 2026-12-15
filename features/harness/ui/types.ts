// The verbs' shapes as the browser sees them (types only, no Node code).

import type { HarnessFile } from "../files.ts";

export type { HarnessFile, HarnessKind } from "../files.ts";
export type { PluginDir, Scope } from "../places.ts";
export type { Setting, SettingsFile } from "../settings.ts";

export type HarnessRead = {
  file: HarnessFile;
  content: string;
  frontmatter: Record<string, unknown> | null;
  body: string;
};
