// Claude's AskUserQuestion: each question's options as choices (several when
// multiSelect), an "Other" choice with a box for the person's own words (T-41:
// the same radio or checkbox as the options, chosen by focusing its box),
// Submit, and Decline (tell Claude
// the user chose not to answer). Once answered it shows the answers.
// A question's first line is its heading and the rest a Markdown body of context;
// option descriptions are Markdown too (T-114, docs/specs/questions.md).

import {
  Badge,
  Button,
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
  Markdown,
  Questionnaire,
  QuestionnaireActions,
  QuestionnaireChoice,
  QuestionnaireChoiceDescription,
  QuestionnaireChoices,
  QuestionnaireDescription,
  QuestionnaireError,
  QuestionnaireInput,
  QuestionnaireItem,
  QuestionnaireNext,
  QuestionnairePrevious,
  QuestionnaireProgress,
  QuestionnaireSubmit,
  QuestionnaireTitle,
} from "@dev-hub/core/ui";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { ChatItem } from "../../chat.ts";
import { splitQuestion } from "../../question.ts";
import { settle } from "./settle.ts";

type QuestionItem = Extract<ChatItem, { kind: "question" }>;
/** Question text → answer; several chosen options join with ", ". */
export type QuestionAnswers = Record<string, string>;

const fieldName = (index: number) => `q${index}`;

/**
 * A question's Other choice (T-41): a choice like the options, so it gets the same
 * radio or checkbox and joins the options' radio group, with the person's own words
 * typed in the box inside it. No option label holds this character.
 */
const OTHER = "\u0000other";

/**
 * Links and mention chips in an option's description sit above its choice input, which
 * covers the whole option: a click there opens the link rather than picking the option.
 */
const RAISED = "[&_a]:relative [&_a]:z-20 [&_button]:relative [&_button]:z-20";

/** One question's state: the options picked, whether Other is chosen, its text. */
type Chosen = { picked: string[]; other: boolean; text: string };
const NOTHING: Chosen = { picked: [], other: false, text: "" };

/**
 * Refused: nothing chosen, or Other chosen with an empty box. Several options and
 * Other together are fine; an empty Other is refused even beside an option.
 */
const refused = ({ picked, other, text }: Chosen) => (other ? !text.trim() : picked.length === 0);

/**
 * One question's answer, read from its own controls: the options checked and, when
 * Other is chosen, its box (the person's own words). Not from the form's data: the
 * questionnaire adds the Other box to the form only once it is typed in, by changing
 * its `form` and `name` attributes, and an answer shouldn't rest on the browser
 * re-associating it (T-35). A box whose Other isn't chosen keeps its text unused.
 */
function answerOf(item: HTMLElement): string {
  let own = "";
  const picked: string[] = [];
  for (const input of item.querySelectorAll<HTMLInputElement>(
    "[data-slot=questionnaire-choice-input]:checked",
  )) {
    if (input.value !== OTHER) picked.push(input.value);
    else
      own =
        item.querySelector<HTMLInputElement>("[data-slot=questionnaire-input]")?.value.trim() ?? "";
  }
  return [...picked, own].filter(Boolean).join(", ");
}

/** A key there types or picks (a text field, a radio): ArrowRight doesn't go on from it. */
function typesOrPicks(el: HTMLElement): boolean {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement)
    return !["button", "checkbox", "reset", "submit"].includes(el.type);
  return el.isContentEditable;
}

function Answered({ item }: { item: QuestionItem }) {
  // A declined question is answered with no answers.
  const declined = !item.answers;
  return (
    <Item
      variant="outline"
      role="group"
      aria-label={declined ? "Declined question" : "Answered question"}
    >
      <ItemContent className="min-w-0 gap-2">
        {item.questions.map((q) => (
          <div key={q.question} className="flex min-w-0 flex-col gap-0.5">
            <ItemDescription>{splitQuestion(q.question).heading}</ItemDescription>
            <ItemTitle>{item.answers?.[q.question] ?? "No answer"}</ItemTitle>
          </div>
        ))}
      </ItemContent>
      {declined ? (
        <Badge className="self-start bg-status-neutral-soft text-status-neutral">Declined</Badge>
      ) : (
        <Badge className="self-start bg-status-success-soft text-status-success">Answered</Badge>
      )}
    </Item>
  );
}

export function QuestionCard({
  item,
  onAnswer,
  onDecline,
}: {
  item: QuestionItem;
  /** A rejected promise re-enables the card and shows its error; so for `onDecline`. */
  onAnswer: (requestId: string, answers: QuestionAnswers) => Promise<unknown> | void;
  onDecline?: (requestId: string) => Promise<unknown> | void;
}) {
  // Disables the card between sending and the answered item arriving.
  const [sent, setSent] = useState<"answers" | "decline" | null>(null);
  const [error, setError] = useState<string>();
  // Each question's choice, by index; the options are controlled so that choosing
  // Other can uncheck them (the questionnaire only unchecks them on typing).
  const [chosen, setChosen] = useState<Chosen[]>(() => item.questions.map(() => NOTHING));
  // Questions the person tried to leave unanswered: they show the error.
  const [tried, setTried] = useState<ReadonlySet<number>>(new Set());
  const [active, setActive] = useState(fieldName(0));
  // Each question's fieldset and Other box, by index.
  const fieldsets = useRef<(HTMLElement | null)[]>([]);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  // Set while the questionnaire moves focus itself (an arrow key, going to another
  // question): arriving in the Other box that way doesn't choose Other; the person's
  // own focus there (a click, Tab) or typing does.
  const moving = useRef(false);
  useEffect(() => {
    moving.current = false;
  }, [active]);
  const definitions = useMemo(
    () =>
      item.questions.map((q, i) => ({
        name: fieldName(i),
        required: true,
        choices: [...q.options.map((o) => ({ value: o.label })), { value: OTHER }],
      })),
    [item.questions],
  );

  if (item.status === "answered") return <Answered item={item} />;

  const change = (i: number, next: (c: Chosen) => Chosen) =>
    setChosen((all) => all.map((c, j) => (j === i ? next(c) : c)));
  const pick = (i: number, multiple: boolean, value: string, on: boolean) =>
    change(i, (c) =>
      multiple
        ? { ...c, picked: on ? [...c.picked, value] : c.picked.filter((v) => v !== value) }
        : { ...c, picked: on ? [value] : [], other: on ? false : c.other },
    );
  // Choosing Other unchecks the picked option on single-select only.
  const chooseOther = (i: number, multiple: boolean, on = true) =>
    change(i, (c) => ({ ...c, other: on, picked: on && !multiple ? [] : c.picked }));
  const refuse = (indexes: number[]) => {
    const now = indexes.filter((i) => refused(chosen[i] ?? NOTHING));
    if (now.length) setTried((t) => new Set([...t, ...now]));
    return now.length > 0;
  };
  const activeIndex = Number(active.slice(1));
  const goTo = (name: string) => {
    if (name === active) return;
    moving.current = true;
    setActive(name);
  };
  const last = activeIndex === item.questions.length - 1;

  // The questionnaire counts an Other chosen with an empty box as an answer (and, on
  // multi-select, an unchecked Other whose box holds text), so the card refuses those
  // on every way it goes on: Next, Enter, Meta+Enter, ArrowRight and Submit.
  const slips = (c: Chosen) => refused(c) && (c.other || c.text.trim() !== "");
  const onKeyDownCapture = (event: KeyboardEvent<HTMLFormElement>) => {
    const target = event.target as HTMLElement;
    const c = chosen[activeIndex] ?? NOTHING;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      moving.current = true;
      // A timer, not a microtask: one runs between the capture and bubble listeners.
      setTimeout(() => (moving.current = false));
      return;
    }
    const modified = event.metaKey || event.ctrlKey;
    const goesOn =
      event.key === "Enter"
        ? modified || !target.closest("button")
        : event.key === "ArrowRight" && !modified && !event.altKey && !typesOrPicks(target);
    if (!goesOn) return;
    if (slips(c)) {
      event.preventDefault();
      event.stopPropagation();
      refuse([activeIndex]);
      return;
    }
    // Enter in a chosen, filled box goes on. The card does it: once an option was picked
    // after typing, the questionnaire no longer counts the box and ignores Enter there.
    if (event.key === "Enter" && !modified && target === boxes.current[activeIndex] && c.other) {
      if (!c.text.trim()) return;
      event.preventDefault();
      event.stopPropagation();
      if (last) event.currentTarget.requestSubmit();
      else goTo(fieldName(activeIndex + 1));
    }
  };

  const send = (what: "answers" | "decline", run: () => Promise<unknown> | void) => {
    setSent(what);
    setError(undefined);
    settle(run, (message) => {
      setSent(null);
      setError(message);
    });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const first = item.questions.findIndex((_, i) => refused(chosen[i] ?? NOTHING));
    if (first >= 0) {
      // A refused question off screen (a swipe, or Submit after going back) comes back.
      refuse([first]);
      goTo(fieldName(first));
      return;
    }
    const answers: QuestionAnswers = {};
    item.questions.forEach((q, i) => {
      const fieldset = fieldsets.current[i];
      answers[q.question] = fieldset ? answerOf(fieldset) : "";
    });
    send("answers", () => onAnswer(item.requestId, answers));
  };

  return (
    <Item variant="outline" role="group" aria-label="Question from Claude">
      <Questionnaire
        items={definitions}
        item={active}
        onItemChange={goTo}
        onSubmit={submit}
        onClickCapture={(event) => {
          const next = (event.target as Element).closest("[data-slot=questionnaire-next]");
          if (!next || !slips(chosen[activeIndex] ?? NOTHING)) return;
          event.preventDefault();
          event.stopPropagation();
          refuse([activeIndex]);
        }}
        onKeyDownCapture={onKeyDownCapture}
        className="min-w-0"
      >
        {item.questions.length > 1 ? <QuestionnaireProgress /> : null}
        {item.questions.map((q, i) => {
          const c = chosen[i] ?? NOTHING;
          const { heading, body } = splitQuestion(q.question);
          return (
            <QuestionnaireItem
              key={q.question}
              ref={(el) => {
                fieldsets.current[i] = el;
              }}
              name={fieldName(i)}
              multiple={q.multiSelect}
              invalid={tried.has(i) && refused(c)}
              required
            >
              <QuestionnaireTitle>
                <Badge variant="secondary" className="me-2 align-middle">
                  {q.header}
                </Badge>
                {heading}
              </QuestionnaireTitle>
              {body ? (
                <QuestionnaireDescription
                  render={<div />}
                  className="mt-1.5 max-w-prose text-foreground"
                >
                  <Markdown text={body} />
                </QuestionnaireDescription>
              ) : null}
              <QuestionnaireChoices>
                {q.options.map((o) => (
                  <QuestionnaireChoice
                    key={o.label}
                    value={o.label}
                    checked={c.picked.includes(o.label)}
                    onChange={(e) => pick(i, q.multiSelect, o.label, e.target.checked)}
                    disabled={sent !== null}
                  >
                    <span className="font-medium">{o.label}</span>
                    {o.description ? (
                      <QuestionnaireChoiceDescription className={RAISED}>
                        <Markdown text={o.description} />
                      </QuestionnaireChoiceDescription>
                    ) : null}
                  </QuestionnaireChoice>
                ))}
                {/* Its name is "Other" plus the box's text; a click on it (not a key) goes on to the box. */}
                <QuestionnaireChoice
                  value={OTHER}
                  checked={c.other}
                  onChange={(e) => chooseOther(i, q.multiSelect, e.target.checked)}
                  onClick={(e) => {
                    const target = e.target as HTMLInputElement;
                    const own = target.dataset.slot === "questionnaire-choice-input";
                    if (own && target.checked && e.detail > 0) boxes.current[i]?.focus();
                  }}
                  disabled={sent !== null}
                  className="items-center py-1.5 [&>[data-slot=questionnaire-choice-indicator]]:translate-y-0"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className="shrink-0 font-medium">Other</span>
                    <QuestionnaireInput
                      ref={(el) => {
                        boxes.current[i] = el;
                      }}
                      aria-label={`Other answer to: ${heading}`}
                      placeholder="Your own answer"
                      onFocus={() => {
                        if (!moving.current) chooseOther(i, q.multiSelect);
                      }}
                      onChange={(e) => {
                        const text = e.target.value;
                        change(i, (prev) => ({
                          ...prev,
                          text,
                          other: true,
                          picked: q.multiSelect ? prev.picked : [],
                        }));
                      }}
                      disabled={sent !== null}
                      className="relative z-20 h-8 min-h-0 cursor-text select-text"
                    />
                  </span>
                </QuestionnaireChoice>
              </QuestionnaireChoices>
              <QuestionnaireError>Choose an option or type your own answer.</QuestionnaireError>
            </QuestionnaireItem>
          );
        })}
        <QuestionnaireActions>
          <QuestionnairePrevious />
          <QuestionnaireNext />
          <QuestionnaireSubmit disabled={sent !== null}>
            {sent === "answers" ? "Sent" : "Submit"}
          </QuestionnaireSubmit>
        </QuestionnaireActions>
      </Questionnaire>
      {error || onDecline ? (
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
          {error ? (
            <p role="alert" className="min-w-0 flex-1 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {onDecline ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ms-auto"
              disabled={sent !== null}
              onClick={() => send("decline", () => onDecline(item.requestId))}
            >
              {sent === "decline" ? "Declining…" : "Decline"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Item>
  );
}
