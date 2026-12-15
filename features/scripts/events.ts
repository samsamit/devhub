import type { VerbContext } from "@dev-hub/core";

/** The folder's files or a setting's command changed through scripts: lists load again. */
export const emitChanged = (ctx: VerbContext) => ctx.emit({ type: "scripts.changed" });
