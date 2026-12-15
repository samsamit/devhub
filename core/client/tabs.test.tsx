// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { openItemTab, setTabs, useItemTab, useTabs } from "./tabs.ts";

afterEach(cleanup);

function Probe({ id }: { id: string }) {
  const tabs = useTabs("ticket");
  const open = useItemTab("ticket", id);
  return <p>{`${tabs.map((t) => t.id).join(",")}|${open ?? "first"}`}</p>;
}

it("gives the running features' tabs for a kind and drops them when they stop", () => {
  const tab = { on: "ticket", id: "x.one", label: "One", Panel: () => null };
  render(<Probe id="t1" />);
  expect(screen.getByText("|first")).toBeTruthy();
  act(() => setTabs(new Map([["ticket", [tab]]])));
  expect(screen.getByText("x.one|first")).toBeTruthy();
  act(() => setTabs(new Map()));
  expect(screen.getByText("|first")).toBeTruthy();
});

it("opens a tab on one item only", () => {
  render(
    <>
      <Probe id="a" />
      <Probe id="b" />
    </>,
  );
  act(() => openItemTab("ticket", "a", "x.pr"));
  expect(screen.getByText("|x.pr")).toBeTruthy();
  expect(screen.getByText("|first")).toBeTruthy();
});
