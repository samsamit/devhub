// @vitest-environment happy-dom
// The permission mode in the composer bar: shown directly, risky modes confirmed,
// Shift+Tab in the message box.

import { TooltipProvider } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Composer } from "./chat/Composer.tsx";
import { PermissionPicker } from "./PermissionPicker.tsx";

afterEach(cleanup);

describe("PermissionPicker", () => {
  it("shows the current mode in the bar, risky ones with a status tone", () => {
    const { rerender } = render(<PermissionPicker mode="acceptEdits" onChange={() => {}} />);
    const trigger = screen.getByLabelText("Permission mode");
    expect(trigger.textContent).toContain("Accept edits");
    expect(trigger.className).not.toContain("status-danger");
    rerender(<PermissionPicker mode="bypassPermissions" onChange={() => {}} />);
    expect(screen.getByLabelText("Permission mode").textContent).toContain("Bypass permissions");
    expect(screen.getByLabelText("Permission mode").className).toContain("bg-status-danger-soft");
  });
});

describe("PermissionPicker keys", () => {
  it.each(["p", "a", "b", "d"])(
    "never changes the mode when %s is typed on its closed trigger (typeahead)",
    (key) => {
      const onChange = vi.fn();
      render(<PermissionPicker mode="default" onChange={onChange} />);
      const trigger = screen.getByLabelText("Permission mode");
      trigger.focus();
      fireEvent.keyDown(trigger, { key });
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("announces each mode change in a live region", () => {
    const { rerender } = render(<PermissionPicker mode="default" onChange={() => {}} />);
    const live = () => document.querySelector('[aria-live="polite"]');
    expect(live()?.textContent ?? "").toBe("");
    rerender(<PermissionPicker mode="acceptEdits" onChange={() => {}} />);
    expect(live()?.textContent).toBe("Permission mode: Accept edits");
  });
});

describe("Composer Shift+Tab", () => {
  it("calls onShiftTab and keeps focus in the box", () => {
    const onShiftTab = vi.fn();
    render(
      <TooltipProvider>
        <Composer onSend={() => {}} onShiftTab={onShiftTab} />
      </TooltipProvider>,
    );
    const box = screen.getByLabelText("Message");
    const event = fireEvent.keyDown(box, { key: "Tab", shiftKey: true });
    expect(onShiftTab).toHaveBeenCalledOnce();
    expect(event).toBe(false); // default prevented
    fireEvent.keyDown(box, { key: "Tab" });
    expect(onShiftTab).toHaveBeenCalledOnce();
  });
});
