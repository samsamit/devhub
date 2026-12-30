// What a person may add as an MCP server (docs/specs/mcp-servers.md 8): the server's JSON as
// `claude mcp add-json` reads it, checked here so nothing odd reaches the command. Its own
// messages never carry the config (a parse error would quote it).

import { VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { SERVER_NAME } from "./names.ts";

export { SERVER_NAME };

export const SCOPES = ["user", "project", "local"] as const;
export type Scope = (typeof SCOPES)[number];

const pairs = z.record(z.string(), z.string());
const Stdio = z.strictObject({
  type: z.literal("stdio").optional(),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  env: pairs.optional(),
});
const Remote = z.strictObject({
  type: z.enum(["http", "sse"]),
  url: z.string().refine((u) => {
    try {
      return ["http:", "https:"].includes(new URL(u).protocol);
    } catch {
      return false;
    }
  }),
  headers: pairs.optional(),
});

/** The config as normalised JSON text, or a VerbFailure that says what shape is wanted. */
export function checkedConfig(text: string): string {
  const wanted = new VerbFailure(
    "the config must be JSON: a stdio server {command, args?, env?} or an http or sse " +
      "server {type, url, headers?}, with no other keys",
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw wanted;
  }
  const found = z.union([Stdio, Remote]).safeParse(parsed);
  if (!found.success) throw wanted;
  return JSON.stringify(found.data);
}
