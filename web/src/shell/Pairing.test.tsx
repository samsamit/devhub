// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Pairing } from "./Pairing.tsx";

afterEach(cleanup);

it("asks for a link in the terminal and says where it is, never showing one", async () => {
  const ask = vi.fn(async () => {});
  render(<Pairing ask={ask} />);
  expect(screen.getByText("Pair this browser")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Show a pairing link in the terminal" }));
  });
  expect(ask).toHaveBeenCalledOnce();
  expect(screen.getByRole("status").textContent).toContain("in dev-hub's terminal now");
  expect(document.body.textContent).not.toMatch(/#pair=/);
});

it("says when the link was spent, and shows an error with the button to retry", async () => {
  const ask = vi.fn(async () => {
    throw new Error("dev-hub answered 500");
  });
  render(<Pairing spent ask={ask} />);
  expect(screen.getByRole("status").textContent).toContain("used already or has expired");
  await act(async () => {
    fireEvent.click(screen.getByRole("button"));
  });
  expect(screen.getByRole("alert").textContent).toBe("Dev-hub answered 500.");
  expect(screen.getByRole("button")).toBeTruthy();
});

it("goes on when another tab pairs this browser", async () => {
  const onPaired = vi.fn();
  render(<Pairing onPaired={onPaired} />);
  const other = new BroadcastChannel("dev-hub.person");
  other.postMessage("something else");
  other.postMessage("paired");
  await vi.waitFor(() => expect(onPaired).toHaveBeenCalledOnce());
  other.close();
});
