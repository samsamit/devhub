// @vitest-environment happy-dom
// The permission and question interactions, and the tool summaries (the composer: composer.render.test.tsx).

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setToolViews } from "@dev-hub/core/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem } from "../../chat.ts";
import { fixtureTranscript } from "./fixtures.ts";
import { PermissionCard } from "./PermissionCard.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { ToolCall } from "./ToolCall.tsx";
import { toolTarget, toolVerb } from "./tool-input.ts";
import { leaveOtherBoxOutOfFormData } from "./test-dom.ts";

afterEach(cleanup);

const find = <K extends ChatItem["kind"]>(id: string) =>
  fixtureTranscript.find((i) => i.id === id) as Extract<ChatItem, { kind: K }>;

describe("PermissionCard", () => {
  it("answers Allow once and shows the diff for an edit", () => {
    const onAnswer = vi.fn();
    render(<PermissionCard item={find<"permission">("perm1")} onAnswer={onAnswer} />);
    expect(screen.getByText(/Edit .*StatusBar\.tsx/)).toBeTruthy();
    expect(screen.getByText("<span>{formatDuration(elapsed)}</span>")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onAnswer).toHaveBeenCalledWith("req-1", "allow");
    expect(screen.getByRole("button", { name: "Deny" }).hasAttribute("disabled")).toBe(true);
  });

  it("answers Deny", () => {
    const onAnswer = vi.fn();
    render(<PermissionCard item={find<"permission">("perm1")} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(onAnswer).toHaveBeenCalledWith("req-1", "deny");
  });

  it("re-enables the buttons and shows the error when the answer fails", async () => {
    const onAnswer = vi.fn().mockRejectedValueOnce(new Error("session stopped"));
    render(<PermissionCard item={find<"permission">("perm1")} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(await screen.findByText("session stopped")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow" }).hasAttribute("disabled")).toBe(false);
  });

  it("shows the outcome once answered, without buttons", () => {
    render(<PermissionCard item={find<"permission">("perm0")} onAnswer={vi.fn()} />);
    expect(screen.getByText("Denied")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
  });
});

describe("QuestionCard", () => {
  const question = find<"question">("q1");

  it("submits one choice, several choices and a free-text answer", () => {
    const onAnswer = vi.fn();
    render(<QuestionCard item={question} onAnswer={onAnswer} />);

    fireEvent.click(screen.getByRole("radio", { name: /Verbose/ }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    fireEvent.click(screen.getByRole("checkbox", { name: /Status bar/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Run detail/ }));
    fireEvent.change(screen.getByLabelText(/Other answer to: Which places/), {
      target: { value: "Logs" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith("req-2", {
      "How should the status bar show long durations?": "Verbose",
      "Which places should also get tooltips with the exact value?": "Status bar, Run detail, Logs",
    });
  });

  // T-35: the Other box joins the form only once typed in (the questionnaire flips its `form`
  // and `name` attributes), so an answer read from the form's data set rests on the browser
  // re-associating it. Here the browser leaves it out; the card reads its own controls.
  it("sends an Other answer even when the browser leaves its box out of the form's data", () => {
    const restore = leaveOtherBoxOutOfFormData();
    try {
      const onAnswer = vi.fn();
      render(<QuestionCard item={question} onAnswer={onAnswer} />);

      // Single-select: an option picked first, then the person's own words in its place.
      fireEvent.click(screen.getByRole("radio", { name: /Verbose/ }));
      fireEvent.change(screen.getByLabelText(/Other answer to: How should/), {
        target: { value: "  Relative, like 2 min ago  " },
      });
      expect((screen.getByRole("radio", { name: /Verbose/ }) as HTMLInputElement).checked).toBe(
        false,
      );
      fireEvent.click(screen.getByRole("button", { name: "Next" }));

      // Multi-select: options and the person's own words together.
      fireEvent.click(screen.getByRole("checkbox", { name: /Status bar/ }));
      fireEvent.change(screen.getByLabelText(/Other answer to: Which places/), {
        target: { value: "Logs" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));

      expect(onAnswer).toHaveBeenCalledWith("req-2", {
        "How should the status bar show long durations?": "Relative, like 2 min ago",
        "Which places should also get tooltips with the exact value?": "Status bar, Logs",
      });
    } finally {
      restore();
    }
  });

  it("keeps an option picked after typing an Other answer, and refuses a blank Other", () => {
    const onAnswer = vi.fn();
    render(<QuestionCard item={question} onAnswer={onAnswer} />);
    const first = screen.getByLabelText(/Other answer to: How should/);
    fireEvent.change(first, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("alert").textContent).toBe("Choose an option or type your own answer.");
    fireEvent.change(first, { target: { value: "Relative" } });
    fireEvent.click(screen.getByRole("radio", { name: /Compact/ }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.change(screen.getByLabelText(/Other answer to: Which places/), {
      target: { value: "Logs" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(onAnswer).toHaveBeenCalledWith("req-2", {
      "How should the status bar show long durations?": "Compact",
      "Which places should also get tooltips with the exact value?": "Logs",
    });
  });

  // T-41: Other is a choice like the options, with the same radio or checkbox.
  describe("the Other choice", () => {
    const single = /Other answer to: How should/;
    const multi = /Other answer to: Which places/;
    const checked = (el: HTMLElement) => (el as HTMLInputElement).checked;
    const otherRadio = () => screen.getByRole("radio", { name: /^Other/ });
    const otherBox = () => screen.getByRole("checkbox", { name: /^Other/ });
    const next = () => fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const submit = () => fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    const onQuestion = () => screen.getByRole("progressbar").getAttribute("aria-valuenow");

    it("has a radio on single-select and a checkbox on multi-select, in the options' group", () => {
      render(<QuestionCard item={question} onAnswer={vi.fn()} />);
      const radio = otherRadio() as HTMLInputElement;
      expect(radio.name).toBe(
        (screen.getByRole("radio", { name: /Compact/ }) as HTMLInputElement).name,
      );
      expect(checked(radio)).toBe(false);
      fireEvent.click(screen.getByRole("radio", { name: /Compact/ }));
      next();
      expect(checked(otherBox())).toBe(false);
    });

    it("is selected by focusing its box, deselecting the option on single-select", () => {
      render(<QuestionCard item={question} onAnswer={vi.fn()} />);
      fireEvent.click(screen.getByRole("radio", { name: /Compact/ }));
      fireEvent.focus(screen.getByLabelText(single));
      expect(checked(otherRadio())).toBe(true);
      expect(checked(screen.getByRole("radio", { name: /Compact/ }))).toBe(false);
    });

    it("is selected by typing, and named Other plus the typed text", () => {
      render(<QuestionCard item={question} onAnswer={vi.fn()} />);
      fireEvent.change(screen.getByLabelText(single), { target: { value: "Relative" } });
      expect(checked(screen.getByRole("radio", { name: "Other Relative" }))).toBe(true);
    });

    it("is checked by focusing its box on multi-select, leaving the checked options", () => {
      render(<QuestionCard item={question} onAnswer={vi.fn()} />);
      fireEvent.click(screen.getByRole("radio", { name: /Compact/ }));
      next();
      fireEvent.click(screen.getByRole("checkbox", { name: /Status bar/ }));
      fireEvent.focus(screen.getByLabelText(multi));
      expect(checked(otherBox())).toBe(true);
      expect(checked(screen.getByRole("checkbox", { name: /Status bar/ }))).toBe(true);
    });

    it("focuses its box when its radio is clicked", () => {
      render(<QuestionCard item={question} onAnswer={vi.fn()} />);
      fireEvent.click(otherRadio(), { detail: 1 });
      expect(checked(otherRadio())).toBe(true);
      expect(document.activeElement).toBe(screen.getByLabelText(single));
    });

    it("keeps its text when an option is picked, and sends it once chosen again", () => {
      const onAnswer = vi.fn();
      render(<QuestionCard item={question} onAnswer={onAnswer} />);
      const box = screen.getByLabelText(single) as HTMLInputElement;
      fireEvent.change(box, { target: { value: "Relative" } });
      fireEvent.click(screen.getByRole("radio", { name: /Verbose/ }));
      expect(checked(otherRadio())).toBe(false);
      expect(box.value).toBe("Relative");
      fireEvent.focus(box);
      expect(checked(screen.getByRole("radio", { name: /Verbose/ }))).toBe(false);
      next();
      fireEvent.click(screen.getByRole("checkbox", { name: /Run detail/ }));
      submit();
      expect(onAnswer).toHaveBeenCalledWith("req-2", {
        "How should the status bar show long durations?": "Relative",
        "Which places should also get tooltips with the exact value?": "Run detail",
      });
    });

    it("refuses an empty Other, on Next and on Submit", () => {
      const onAnswer = vi.fn();
      render(<QuestionCard item={question} onAnswer={onAnswer} />);
      fireEvent.focus(screen.getByLabelText(single));
      next();
      expect(screen.getByRole("alert").textContent).toBe(
        "Choose an option or type your own answer.",
      );
      expect(onQuestion()).toBe("1");
      fireEvent.change(screen.getByLabelText(single), { target: { value: "Relative" } });
      expect(screen.queryByRole("alert")).toBeNull();
      next();
      // Multi-select: a checked but empty Other is refused even beside a checked option.
      fireEvent.click(screen.getByRole("checkbox", { name: /Status bar/ }));
      fireEvent.click(otherBox(), { detail: 1 });
      submit();
      expect(onAnswer).not.toHaveBeenCalled();
      expect(screen.getByRole("alert").textContent).toBe(
        "Choose an option or type your own answer.",
      );
      // Unchecked again, its text (none here) is left out.
      fireEvent.click(otherBox());
      submit();
      expect(onAnswer).toHaveBeenCalledWith("req-2", {
        "How should the status bar show long durations?": "Relative",
        "Which places should also get tooltips with the exact value?": "Status bar",
      });
    });

    it("leaves an unchecked Other's text out on multi-select", () => {
      const onAnswer = vi.fn();
      render(<QuestionCard item={question} onAnswer={onAnswer} />);
      fireEvent.click(screen.getByRole("radio", { name: /Compact/ }));
      next();
      fireEvent.change(screen.getByLabelText(multi), { target: { value: "Logs" } });
      fireEvent.click(otherBox());
      expect(checked(otherBox())).toBe(false);
      // Nothing chosen now: refused.
      submit();
      expect(onAnswer).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("checkbox", { name: /Session list/ }));
      submit();
      expect(onAnswer).toHaveBeenCalledWith("req-2", {
        "How should the status bar show long durations?": "Compact",
        "Which places should also get tooltips with the exact value?": "Session list",
      });
    });

    it("refuses an empty Other on Enter too", () => {
      const onAnswer = vi.fn();
      render(<QuestionCard item={question} onAnswer={onAnswer} />);
      const box = screen.getByLabelText(single);
      fireEvent.focus(box);
      fireEvent.keyDown(box, { key: "Enter", metaKey: true });
      expect(screen.getByRole("alert")).toBeTruthy();
      expect(onQuestion()).toBe("1");
    });

    it("refuses an empty Other on Meta+Enter from a button and on ArrowRight", () => {
      render(<QuestionCard item={question} onAnswer={vi.fn()} />);
      fireEvent.focus(screen.getByLabelText(single));
      const nextButton = screen.getByRole("button", { name: "Next" });
      fireEvent.keyDown(nextButton, { key: "Enter", metaKey: true });
      expect(onQuestion()).toBe("1");
      fireEvent.keyDown(nextButton, { key: "ArrowRight" });
      expect(onQuestion()).toBe("1");
      expect(screen.getByRole("alert")).toBeTruthy();
    });

    it("goes back to a refused question that isn't on screen", () => {
      const onAnswer = vi.fn();
      render(<QuestionCard item={question} onAnswer={onAnswer} />);
      fireEvent.click(screen.getByRole("radio", { name: /Compact/ }));
      next();
      // Multi-select: an unchecked Other holding text still counts for the questionnaire.
      fireEvent.change(screen.getByLabelText(multi), { target: { value: "Logs" } });
      fireEvent.click(otherBox());
      fireEvent.keyDown(screen.getByRole("button", { name: "Previous" }), { key: "ArrowRight" });
      expect(onQuestion()).toBe("2");
      fireEvent.click(screen.getByRole("button", { name: "Previous" }));
      // Back on question 1, Submit (as a swipe would) finds question 2 refused and shows it.
      fireEvent.submit(screen.getByRole("button", { name: "Next" }).closest("form")!);
      expect(onAnswer).not.toHaveBeenCalled();
      expect(onQuestion()).toBe("2");
      expect(screen.getByRole("alert").textContent).toBe(
        "Choose an option or type your own answer.",
      );
    });

    it("sends on Enter in the box after switching back to Other", () => {
      const onAnswer = vi.fn();
      render(<QuestionCard item={question} onAnswer={onAnswer} />);
      const box = screen.getByLabelText(single);
      fireEvent.change(box, { target: { value: "Relative" } });
      fireEvent.click(screen.getByRole("radio", { name: /Verbose/ }));
      fireEvent.click(otherRadio(), { detail: 1 });
      fireEvent.keyDown(box, { key: "Enter" });
      expect(onQuestion()).toBe("2");
      fireEvent.click(screen.getByRole("checkbox", { name: /Run detail/ }));
      const last = screen.getByLabelText(multi);
      fireEvent.change(last, { target: { value: "Logs" } });
      fireEvent.click(screen.getByRole("checkbox", { name: /Session list/ }));
      fireEvent.click(otherBox());
      fireEvent.click(otherBox(), { detail: 1 });
      fireEvent.keyDown(last, { key: "Enter" });
      expect(onAnswer).toHaveBeenCalledWith("req-2", {
        "How should the status bar show long durations?": "Relative",
        "Which places should also get tooltips with the exact value?":
          "Run detail, Session list, Logs",
      });
    });

    it("isn't checked by arrowing into its box on multi-select", () => {
      render(<QuestionCard item={question} onAnswer={vi.fn()} />);
      fireEvent.click(screen.getByRole("radio", { name: /Compact/ }));
      next();
      const first = screen.getByRole("checkbox", { name: /Status bar/ });
      first.focus();
      fireEvent.keyDown(first, { key: "ArrowUp" });
      expect(document.activeElement).toBe(screen.getByLabelText(multi));
      expect(checked(otherBox())).toBe(false);
    });
  });

  it("declines, and re-enables with the error when that fails", async () => {
    const onDecline = vi.fn().mockRejectedValueOnce(new Error("no pending request"));
    render(<QuestionCard item={question} onAnswer={vi.fn()} onDecline={onDecline} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onDecline).toHaveBeenCalledWith("req-2");
    expect(await screen.findByText("no pending request")).toBeTruthy();
    const decline = screen.getByRole("button", { name: "Decline" });
    expect(decline.hasAttribute("disabled")).toBe(false);
    fireEvent.click(decline);
    expect(onDecline).toHaveBeenCalledTimes(2);
  });

  // T-114: a question's first line is its heading; the rest is a Markdown body of context.
  it("shows the first line as the heading and renders the body and option descriptions as Markdown", () => {
    const text =
      "Merge the acme fix before the release?\n\nThe fix touches **billing**; see [the run](https://example.com/run/1).";
    const onAnswer = vi.fn();
    const { container } = render(
      <QuestionCard
        item={{
          ...question,
          questions: [
            {
              question: text,
              header: "Release",
              multiSelect: false,
              options: [
                {
                  label: "Merge",
                  description: "Ships with [the notes](https://example.com/notes)",
                },
                { label: "Wait", description: "Holds the release" },
              ],
            },
          ],
        }}
        onAnswer={onAnswer}
      />,
    );
    const legend = container.querySelector("legend")!;
    expect(legend.textContent).toBe("ReleaseMerge the acme fix before the release?");
    expect(container.querySelector("strong")?.textContent).toBe("billing");
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://example.com/run/1", "https://example.com/notes"]);
    fireEvent.click(screen.getByRole("radio", { name: /Merge/ }));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    // The answer stays keyed by the whole question, as the SDK asked it.
    expect(onAnswer).toHaveBeenCalledWith("req-2", { [text]: "Merge" });
  });

  it("shows a declined question as declined", () => {
    render(
      <QuestionCard item={{ ...question, status: "answered", answers: null }} onAnswer={vi.fn()} />,
    );
    expect(screen.getByText("Declined")).toBeTruthy();
  });

  it("shows the answers once answered", () => {
    render(
      <QuestionCard
        item={{
          ...question,
          status: "answered",
          answers: { [question.questions[0]!.question]: "Compact" },
        }}
        onAnswer={vi.fn()}
      />,
    );
    expect(screen.getByText("Compact")).toBeTruthy();
    expect(screen.getByText("Answered")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
  });
});

describe("ToolCall", () => {
  it("opens a subagent's subsession", () => {
    const onOpen = vi.fn();
    render(<ToolCall item={find<"tool">("t-task")} onOpenSubsession={onOpen} />);
    expect(screen.getByText(/Find every place that shows a duration/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Open subagent/ }));
    expect(onOpen).toHaveBeenCalledWith("sub-explore-1");
  });

  it("shows the view a feature registered under a call of its verb", () => {
    const View = ({ result }: { result: string | null }) => <p>{`card ${result}`}</p>;
    setToolViews(new Map([["hiring.propose", View]]));
    try {
      const item: Extract<ChatItem, { kind: "tool" }> = {
        ...find<"tool">("t-task"),
        name: "mcp__devhub__hiring_propose",
        input: {},
        result: "{}",
        status: "done",
        subsessionId: null,
      };
      render(<ToolCall item={item} onOpenSubsession={vi.fn()} />);
      expect(screen.getByText("card {}")).toBeTruthy();
      cleanup();
      render(
        <ToolCall
          item={{ ...item, name: "mcp__devhub__hiring_list" }}
          onOpenSubsession={vi.fn()}
        />,
      );
      expect(screen.queryByText("card {}")).toBeNull();
    } finally {
      setToolViews(new Map());
    }
  });

  it("shows a subagent's controls for its subsession", () => {
    const Controls = ({ id, name }: { id: string; name: string }) => (
      <span>{`controls ${id} ${name}`}</span>
    );
    render(
      <ToolCall item={find<"tool">("t-task")} onOpenSubsession={vi.fn()} Controls={Controls} />,
    );
    expect(screen.getByText(/^controls sub-explore-1 /)).toBeTruthy();
  });

  it("summarises each tool in one line", () => {
    expect(toolVerb("Bash", "running")).toBe("Running");
    expect(toolTarget("Bash", { command: "ls", description: "List files" })).toBe("List files");
    expect(toolTarget("Grep", { pattern: "x", path: "src" })).toBe("x in src");
    expect(toolVerb("mcp__linear__get_issue", "done")).toBe("linear: get_issue");
    expect(toolTarget("TodoWrite", find<"tool">("t-todo").input)).toBe("2 of 4 done");
  });
});
