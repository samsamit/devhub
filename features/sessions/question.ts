// How a question carries its context (T-114, docs/specs/questions.md): Claude Code's
// AskUserQuestion has one text per question, so its first line is the heading (the
// decision, in a line) and what follows it is a Markdown body of context. A one-line
// question is all heading.

export type QuestionParts = { heading: string; body: string };

/** A question's heading (its first line) and Markdown body (the rest). */
export function splitQuestion(text: string): QuestionParts {
  const trimmed = text.trim();
  const [heading = "", ...rest] = trimmed.split(/\r?\n/);
  return { heading: heading.trim(), body: rest.join("\n").trim() };
}

/**
 * How to write a question so the card reads well: what a session that may ask the user
 * gets in its `devhub` server's instructions, beside the mention guide.
 */
export const QUESTION_GUIDE =
  "When you ask the user with AskUserQuestion, write each question so they can decide " +
  "without opening anything else: its first line is the decision in one line (dev-hub " +
  "shows it as the card's heading); then, after a blank line, 2–4 sentences of Markdown " +
  "context (what you found, why it matters, the trade-off) with mention links to the PR, " +
  "ticket, file or session it concerns. Each option's description says what choosing it " +
  "leads to.";
