// The person's external editor as data (docs/specs/file-view.md 3): a command as an argument
// list with placeholders, the editors dev-hub knows, and how the placeholders are filled. Pure,
// so the settings page and the server read it alike; editor-run.ts looks programs up and runs them.

/** What a click on a file does: show it in dev-hub, or open it in the external editor. */
export const OPENS = ["here", "editor"] as const;
export type Opens = (typeof OPENS)[number];

export type EditorSetting = {
  opens: Opens;
  /** The command in use, the program first; null when there is none. */
  command: string[] | null;
  /** What people call it ("VS Code"); null without a command. */
  editor: string | null;
  /** Whether the person set the command here, or it is $VISUAL or $EDITOR's. */
  source: "setting" | "environment" | null;
};

/** An editor dev-hub can fill in, with its command when it is on this machine. */
export type EditorPreset = { id: string; name: string; command: string[] | null };

const GOTO = ["-g", "{path}:{line}"];
const COLON = ["{path}:{line}"];
const LINE_FLAG = ["--line", "{line}", "{path}"];

export type KnownEditor = {
  id: string;
  name: string;
  args: string[];
  /** Where its program is in its macOS app, when it isn't on PATH. */
  mac?: string;
};

/** The editors with a preset, by their program's name. */
export const PRESETS: KnownEditor[] = [
  {
    id: "code",
    name: "VS Code",
    args: GOTO,
    mac: "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
  },
  {
    id: "cursor",
    name: "Cursor",
    args: GOTO,
    mac: "/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
  },
  { id: "zed", name: "Zed", args: COLON, mac: "/Applications/Zed.app/Contents/MacOS/cli" },
  {
    id: "idea",
    name: "IntelliJ IDEA",
    args: LINE_FLAG,
    mac: "/Applications/IntelliJ IDEA.app/Contents/MacOS/idea",
  },
  {
    id: "webstorm",
    name: "WebStorm",
    args: LINE_FLAG,
    mac: "/Applications/WebStorm.app/Contents/MacOS/webstorm",
  },
  {
    id: "subl",
    name: "Sublime Text",
    args: COLON,
    mac: "/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl",
  },
];

/** More editors whose way to open at a line is known, for $VISUAL and $EDITOR. */
const ALSO: KnownEditor[] = [
  { id: "code-insiders", name: "VS Code Insiders", args: GOTO },
  { id: "codium", name: "VSCodium", args: GOTO },
  { id: "vscodium", name: "VSCodium", args: GOTO },
  { id: "windsurf", name: "Windsurf", args: GOTO },
  { id: "positron", name: "Positron", args: GOTO },
  { id: "zeditor", name: "Zed", args: COLON },
  { id: "sublime_text", name: "Sublime Text", args: COLON },
  { id: "pycharm", name: "PyCharm", args: LINE_FLAG },
  { id: "goland", name: "GoLand", args: LINE_FLAG },
  { id: "phpstorm", name: "PhpStorm", args: LINE_FLAG },
  { id: "rubymine", name: "RubyMine", args: LINE_FLAG },
];
const KNOWN = [...PRESETS, ...ALSO];

/** Editors that need a terminal: dev-hub has none to give them. */
const TERMINAL = new Set(
  "vi vim nvim nano pico ed ex micro hx helix kak joe mg emacs ne jed".split(" "),
);

/**
 * Programs that run the file they are given: a click on a file an agent wrote would run it. Not
 * a complete list (it can't be), so a program dev-hub doesn't know is said to be one it doesn't.
 */
const RUNS_FILES = new Set(
  (
    "sh bash zsh fish dash ksh csh tcsh env xargs exec sudo nohup node deno bun tsx npx python " +
    "python3 ruby perl php lua osascript make xdg-open gio start cmd powershell pwsh explorer"
  ).split(" "),
);

/** A program's own name: no folder, no .exe. */
const programName = (program: string) =>
  program
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(exe|cmd|bat)$/i, "");
const known = (program: string) =>
  KNOWN.find((e) => e.mac === program || e.id === programName(program).toLowerCase());

/** What to call the editor a program is. */
export const editorName = (program: string): string => known(program)?.name ?? programName(program);

/** Whether dev-hub knows this program as an editor. */
export const isKnownEditor = (program: string) => known(program) !== undefined;

/** Why a program can't be the editor, or null. */
export function programProblem(
  [program, ...args]: readonly [string, ...string[]],
  windows: boolean,
): string | null {
  const name = programName(program);
  const lower = name.toLowerCase();
  // `open {path}` starts an app or a .command file; `open -a Name {path}` gives it to that app.
  const opens = lower === "open" && !args.some((arg) => /^-[abet]$/.test(arg));
  if (RUNS_FILES.has(lower.replace(/[\d.]+$/, "")) || RUNS_FILES.has(lower) || opens) {
    return `${name} would run the file instead of editing it: give the editor's own program`;
  }
  if (TERMINAL.has(lower)) {
    return `${name} needs a terminal, which dev-hub has none of: use an editor with its own window`;
  }
  // Node runs a .cmd or .bat only through a shell, which dev-hub never uses.
  if (windows && !/\.exe$/i.test(program))
    return "on Windows, give the full path of the editor's .exe";
  return null;
}

/** $VISUAL or $EDITOR as a command: its words, then how that editor takes a file and a line. */
export function environmentCommand(value: string): string[] {
  const words = value.trim().split(/\s+/);
  return [...words, ...(known(words[0]!)?.args ?? ["{path}"])];
}

const PLACEHOLDERS = new Set(["path", "line", "project"]);
const MAX_ARGS = 20;
const MAX_LENGTH = 1000;

/** Why a command's shape isn't usable, or null. The program itself is looked up by the server. */
export function commandProblem(command: readonly string[]): string | null {
  const [program, ...args] = command;
  if (!program?.trim()) return "the command is empty";
  if (args.length > MAX_ARGS) return `the command has more than ${MAX_ARGS} arguments`;
  if (command.some((part) => part.length > MAX_LENGTH)) {
    return `a part of the command is longer than ${MAX_LENGTH} characters`;
  }
  if (
    command.some((part) =>
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]/u.test(part),
    )
  ) {
    return "the command holds a character that can't be seen";
  }
  if (/[{}]/.test(program)) return "the program can't be a placeholder";
  for (const arg of args) {
    for (const [whole, name] of arg.matchAll(/\{(\w*)\}/g)) {
      if (!PLACEHOLDERS.has(name!)) {
        return `${whole} isn't known: use {path}, {line} or {project}`;
      }
    }
    // `{project}/run.sh` or `{path}/run.sh` would name a file an agent can write.
    if (arg.includes("{project}") && !/^([^{}]*=)?\{project\}$/.test(arg)) {
      return "{project} must be an argument of its own";
    }
    if (arg.includes("{path}") && !/^([^{}]*=)?\{path\}([:+]\{line\})?$/.test(arg)) {
      return "{path} must be an argument of its own, with nothing but :{line} after it";
    }
  }
  if (!args.some((arg) => arg.includes("{path}"))) {
    return "add {path} where the file goes, for example: code -g {path}:{line}";
  }
  return null;
}

/**
 * The arguments with the placeholders filled, each in one pass, so a file named `{line}` stays
 * itself. Without a line (a folder, or none asked for) what stands for it goes: `:{line}`
 * beside the path, or an argument of its own with the flag before it.
 */
export function fillArgs(
  args: readonly string[],
  values: { path: string; project: string; line?: number },
): string[] {
  const out: string[] = [];
  for (const arg of args) {
    let text = arg;
    if (values.line === undefined && arg.includes("{line}")) {
      if (!arg.includes("{path}")) {
        if (arg === "{line}" && out.at(-1)?.startsWith("-")) out.pop();
        continue;
      }
      text = arg.replace(/[:+]\{line\}$/, "");
    }
    out.push(
      text.replace(/\{(path|line|project)\}/g, (_, name: "path" | "line" | "project") =>
        String(values[name]),
      ),
    );
  }
  return out;
}
