// The kinds of starting file "New script" writes, as data the page and the server share.

export const KINDS = ["workspace", "trigger", "editor"] as const;
export type ScriptKind = (typeof KINDS)[number];

export const KIND_INFO: Record<ScriptKind, { label: string; name: string; setIn: string }> = {
  workspace: {
    label: "Workspace adapter",
    name: "workspace-adapter.mjs",
    setIn: "Project settings → Workspaces → Custom",
  },
  trigger: {
    label: "Trigger script",
    name: "trigger-script.mjs",
    setIn: "a trigger's Run my script action",
  },
  editor: { label: "Editor wrapper", name: "editor-wrapper.sh", setIn: "Settings → Files" },
};

/** A file name the folder takes: no folder, nothing hidden. */
export const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
