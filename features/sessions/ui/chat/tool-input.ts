// Reads Claude Code tool inputs (untyped records) into what the chat shows.
// Pure, so the one-line summaries are testable without React.

type Input = Record<string, unknown>;

export const str = (input: Input, key: string): string => {
  const value = input[key];
  return typeof value === "string" ? value : "";
};

export type Todo = { content: string; status: "pending" | "in_progress" | "completed" };

export function todosOf(input: Input): Todo[] {
  const todos = input.todos;
  if (!Array.isArray(todos)) return [];
  return todos.flatMap((t: unknown) => {
    if (typeof t !== "object" || t === null) return [];
    const { content, status } = t as Record<string, unknown>;
    if (typeof content !== "string") return [];
    const s = status === "in_progress" || status === "completed" ? status : "pending";
    return [{ content, status: s }];
  });
}

export type Edit = { oldText: string; newText: string };

/** The old → new pairs of an Edit, MultiEdit or Write call; empty for other tools. */
export function editsOf(name: string, input: Input): Edit[] {
  if (name === "Edit")
    return [{ oldText: str(input, "old_string"), newText: str(input, "new_string") }];
  if (name === "Write") return [{ oldText: "", newText: str(input, "content") }];
  if (name === "MultiEdit" && Array.isArray(input.edits)) {
    return input.edits.flatMap((e: unknown) => {
      if (typeof e !== "object" || e === null) return [];
      const r = e as Input;
      return [{ oldText: str(r, "old_string"), newText: str(r, "new_string") }];
    });
  }
  return [];
}

export const isEditTool = (name: string) =>
  name === "Edit" || name === "MultiEdit" || name === "Write";
export const isAgentTool = (name: string) => name === "Task" || name === "Agent";

/** Lines added and removed across a set of edits (a rough count, for the summary line). */
export function editStat(edits: Edit[]): { added: number; removed: number } {
  const count = (s: string) => (s === "" ? 0 : s.replace(/\n$/, "").split("\n").length);
  let added = 0;
  let removed = 0;
  for (const e of edits) {
    added += count(e.newText);
    removed += count(e.oldText);
  }
  return { added, removed };
}

/** `mcp__server__tool` → `server: tool`. */
export function toolLabel(name: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return mcp ? `${mcp[1]}: ${mcp[2]}` : name;
}

/** The one-line target of a tool call: a path, a command, a pattern, a URL. */
export function toolTarget(name: string, input: Input): string {
  switch (name) {
    case "Read":
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return str(input, "file_path") || str(input, "notebook_path");
    case "Bash":
      return str(input, "description") || str(input, "command");
    case "Grep":
    case "Glob": {
      const path = str(input, "path");
      return path ? `${str(input, "pattern")} in ${path}` : str(input, "pattern");
    }
    case "WebFetch":
      return str(input, "url");
    case "WebSearch":
      return str(input, "query");
    case "Task":
    case "Agent":
      return str(input, "description");
    case "TodoWrite": {
      const todos = todosOf(input);
      const done = todos.filter((t) => t.status === "completed").length;
      return `${done} of ${todos.length} done`;
    }
    default:
      return "";
  }
}

const verbs: Record<string, [running: string, done: string, failed: string]> = {
  Read: ["Reading", "Read", "Failed to read"],
  Edit: ["Editing", "Edited", "Failed to edit"],
  MultiEdit: ["Editing", "Edited", "Failed to edit"],
  Write: ["Writing", "Wrote", "Failed to write"],
  Bash: ["Running", "Ran", "Failed to run"],
  Grep: ["Searching", "Searched", "Failed to search"],
  Glob: ["Finding files", "Found files", "Failed to find files"],
  WebFetch: ["Fetching", "Fetched", "Failed to fetch"],
  WebSearch: ["Searching the web", "Searched the web", "Failed to search the web"],
  TodoWrite: ["Updating todos", "Updated todos", "Failed to update todos"],
  Task: ["Running agent", "Ran agent", "Agent failed"],
  Agent: ["Running agent", "Ran agent", "Agent failed"],
};

/** The verb for a tool call's line, agreeing with its status. */
export function toolVerb(name: string, status: "running" | "done" | "error"): string {
  const words = verbs[name];
  if (!words) return status === "error" ? `Failed: ${toolLabel(name)}` : toolLabel(name);
  return words[status === "running" ? 0 : status === "done" ? 1 : 2];
}

/** Lines in a tool result, for a match count. Empty results count 0. */
export function lineCount(text: string | null): number {
  if (!text) return 0;
  return text.replace(/\n$/, "").split("\n").length;
}
