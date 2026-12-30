// What an MCP server's error line may keep: every value of its config is cut out of it.

import { expect, it } from "vite-plus/test";
import { scrubError } from "./rows.ts";

const config = {
  type: "http",
  command: "/opt/bin/acme-mcp",
  args: ["--key=sekret-arg", "--plain", "ab"],
  url: "https://user:pa55word@mcp.example.com/tenant-42/sse?token=q%20uery-val&x=1",
  env: { ACME_ENV: "env-value-1", API: "${ACME_HOME}/data" },
  headers: { Authorization: "Bearer hdr-secret-9" },
};
const env = { ACME_HOME: "/home/acme-home" };

it.each([
  ["a URL query value", "bad token q uery-val", "bad token …"],
  ["the whole URL", `GET ${config.url} failed`, "GET … failed"],
  ["a URL path", "no route /tenant-42/sse", "no route …"],
  ["user and password", "login user:pa55word rejected", "login … rejected"],
  ["an env value", "env-value-1 not accepted", "… not accepted"],
  ["a header value and its parts", "sent Bearer hdr-secret-9: hdr-secret-9", "sent …: …"],
  ["a --key=value arg", "bad sekret-arg", "bad …"],
  ["a ${VAR} expansion", "can't open /home/acme-home/data", "can't open …"],
  ["the command path, down to its name", "spawn /opt/bin/acme-mcp ENOENT", "spawn acme-mcp ENOENT"],
  ["a short value, kept", "ab went wrong", "ab went wrong"],
  ["newlines, folded", "line one\n\n  line two", "line one line two"],
])("scrubs %s", (_name, error, expected) => {
  expect(scrubError(error, config, env)).toBe(expected);
});

it("cuts a long error to 300 characters", () => {
  expect(scrubError("x".repeat(500), {})).toHaveLength(300);
});
