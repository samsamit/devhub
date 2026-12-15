// Lines of a file in a PR as context (docs/specs/code-references.md 5, context-picker.md 7):
// the person marked them in a `pulls.lines` view and attached them to a message. The server
// reads them itself at send time, through pulls.fileAt (its cache, its GraphQL head and its
// base from the patch); the browser's copy is never trusted. `h` is a fingerprint of the lines
// as the view showed them, so a change since is said, not hidden. Everything read was written
// by other people: every string of it goes through visible(), and core's block escapes the rest.
// A read that fails is told in a short line, never thrown: the send must not fail.

import {
  linesHash,
  numberedLines,
  splitLineRange,
  splitLines,
  VerbFailure,
  visible,
  type ContextProvider,
} from "@dev-hub/core";
import type { Poller } from "./poller.ts";
import type { fileAtVerb } from "./verbs/file-at.ts";

type FileAtOut = {
  side: "head" | "base";
  commit: string;
  headOid: string;
  outdated: boolean;
  asked?: string;
  truncated?: boolean;
  text?: string;
  lines?: { line: number; text: string }[];
  binary: boolean;
};

/** The pulls.fileAt verb, whose schema and run the provider uses. */
type FileAt = ReturnType<typeof fileAtVerb>;

const span = (from: number, to: number) => (from === to ? String(from) : `${from}–${to}`);
const noun = (from: number, to: number) => (from === to ? "Line" : "Lines");

/** The lines of runs of consecutive numbers, a ⋯ line between two runs. */
function sparseBlock(shown: readonly { line: number; text: string }[]): string {
  const runs: { line: number; text: string }[][] = [];
  for (const l of shown) {
    const run = runs.at(-1);
    if (run && run.at(-1)!.line + 1 === l.line) run.push(l);
    else runs.push([l]);
  }
  return runs
    .map((run) =>
      numberedLines(
        run[0]!.line,
        run.map((l) => l.text),
      ),
    )
    .join("\n⋯\n");
}

export function prContext(poller: Poller, fileAt: FileAt): ContextProvider {
  return {
    kind: "pr",
    read: async ({ target, params }, _mode, ctx) => {
      const slash = target.indexOf("/");
      const digits = slash < 0 ? "" : target.slice(0, slash);
      if (!/^[1-9]\d{0,9}$/.test(digits) || Number(digits) > 2 ** 31 - 1) return null;
      const number = Number(digits);
      const { base: path, range } = splitLineRange(target.slice(slash + 1));
      // The side, the commit and the path are the verb's schema's to judge (below).
      const side = params.side ?? "head";
      const commit = params.commit?.toLowerCase();

      const named = params.project;
      if (!named) return null;
      const { projects } = (await ctx.call!("projects.list", { includeHidden: true })) as {
        projects: { id: string; name?: string }[];
      };
      const project =
        projects.find((p) => p.id === named) ?? projects.find((p) => p.name === named);
      if (!project) return null;

      const parsed = fileAt.input.safeParse({
        projectId: project.id,
        number,
        path,
        side,
        ...(commit ? { commit } : {}),
      });
      if (!parsed.success) return null;

      let repo: string | null = null;
      try {
        repo = poller.repoFor(project.id);
      } catch (error) {
        if (!(error instanceof VerbFailure)) throw error;
      }
      const where = visible(path);
      const wherePr = `in PR #${number}${repo ? ` (${visible(repo)})` : ""}`;
      const title = `#${number} ${visible(path.split("/").at(-1)!)}${range ? `:${span(range.from, range.to)}` : ""}${side === "base" ? " (old)" : ""}`;
      const label = range ? `${noun(range.from, range.to)} ${span(range.from, range.to)}` : "File";
      const sideWords = side === "head" ? "new (head) side" : "old (base) side";

      let file: FileAtOut;
      try {
        file = (await fileAt.run(parsed.data, ctx)) as FileAtOut;
      } catch (error) {
        if (!(error instanceof VerbFailure)) throw error;
        return {
          title,
          text: `${label} of ${where} ${wherePr}, ${sideWords}\nCouldn't be read: ${visible(error.message)}`,
        };
      }
      const heading = `${label} of ${where} ${wherePr}, ${sideWords}, commit ${file.commit.slice(0, 7)}${file.asked ? ` (picked at ${visible(file.asked.slice(0, 7))})` : ""}`;
      if (file.binary) {
        return {
          title,
          text: `${heading}\n${where} is a binary file: there are no lines to give.`,
        };
      }

      const notes: string[] = [];
      let body = "";
      let shown: string[] = [];
      if (file.side === "base") {
        const have = (file.lines ?? []).filter(
          (l) => !range || (l.line >= range.from && l.line <= range.to),
        );
        shown = have.map((l) => l.text);
        notes.push(
          "(the old side comes from the PR's latest changes: only the lines the patch holds, and their numbers may have moved)",
        );
        if (have.length === 0) notes.push("The patch holds none of these lines.");
        else body = sparseBlock(have.map((l) => ({ line: l.line, text: visible(l.text) })));
      } else {
        if (file.outdated) {
          notes.push(
            `(the PR's head is now ${file.headOid.slice(0, 7)}: these lines may have moved)`,
          );
        }
        const read = splitLines(file.text ?? "");
        // A cut file ends in a partial line: it is dropped, and the cut is said below.
        const all = file.truncated ? read.slice(0, -1) : read;
        const from = range?.from ?? 1;
        const to = range?.to ?? all.length;
        shown = all.slice(from - 1, to);
        if (to > all.length) {
          const missing = Math.max(from, all.length + 1);
          const count = `${all.length} ${all.length === 1 ? "line" : "lines"}`;
          const gone = `${noun(missing, to).toLowerCase()} ${span(missing, to)} ${missing === to ? "isn't" : "aren't"}`;
          notes.push(
            file.truncated
              ? `Only the first 256 KB could be read (${count}), so ${gone} in what was read.`
              : `The file has ${count}, so ${gone} in it.`,
          );
        }
        if (shown.length > 0) body = numberedLines(from, shown.map(visible));
      }
      if (range && params.h && shown.length > 0 && params.h !== linesHash(shown)) {
        notes.push("These lines changed since the person picked them: this is what they hold now.");
      }
      return { title, text: [heading, ...notes, ...(body ? [body] : [])].join("\n") };
    },
  };
}
