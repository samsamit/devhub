// A chip opens in the right pane from wherever the chat is (T-64).

import { beforeEach, expect, it } from "vite-plus/test";
import type { ViewRef } from "./feature-ui.ts";
import { closeView, layoutStore, openView, paneBack } from "./layout.ts";
import { openMention } from "./mentions.ts";

const chat: ViewRef = { kind: "session", params: { id: "chat" } };
const ticket: ViewRef = { kind: "ticket", params: { id: "T-1" } };
const views = () => layoutStore.getState().views;

beforeEach(() => {
  closeView("center");
  closeView("right");
});

it("opens on the right from a chat in the center, keeping the chat", () => {
  openView(chat, "center");
  openMention(ticket);
  expect(views()).toEqual({ center: chat, right: ticket });
});

it("opens on the right over a chat in the right pane, and Back brings the chat back", () => {
  openView(chat, "right");
  openMention(ticket, { altKey: false });
  expect(views().right).toEqual(ticket);
  paneBack("right");
  expect(views().right).toEqual(chat);
});

it("Alt opens in the center, from either pane", () => {
  openView(chat, "right");
  openMention(ticket, { altKey: true });
  expect(views()).toEqual({ center: ticket, right: chat });
});
