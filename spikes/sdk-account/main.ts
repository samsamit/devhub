// Spike: does the Agent SDK run the user's installed `claude` on their own
// login, billed to their subscription? (D3, D6)
//
//   node main.ts          read the account only; sends no prompt
//   node main.ts --turn   also send one tiny Haiku turn and print the
//                         rate-limit events, which only subscriptions get
//
// Throwaway: answers one question, then gets deleted or folded into core.

import { execFileSync } from "node:child_process";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

const claudePath = execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
const claudeVersion = execFileSync(claudePath, ["--version"], { encoding: "utf8" }).trim();

// An API key in the environment would win over the claude.ai login.
const env: Record<string, string | undefined> = { ...process.env, ANTHROPIC_API_KEY: undefined };
const sendTurn = process.argv.includes("--turn");

const abort = new AbortController();

async function* prompt(): AsyncGenerator<SDKUserMessage> {
  if (sendTurn) {
    yield {
      type: "user",
      message: { role: "user", content: "Reply with the single word OK." },
      parent_tool_use_id: null,
      session_id: "",
    };
  }
  await new Promise((resolve) => abort.signal.addEventListener("abort", resolve));
}

const q = query({
  prompt: prompt(),
  options: {
    pathToClaudeCodeExecutable: claudePath,
    env,
    abortController: abort,
    persistSession: false,
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: {},
    tools: [],
    maxTurns: 1,
    model: "haiku",
  },
});

const init = await q.initializationResult();
console.log("binary      ", claudePath, `(${claudeVersion})`);
console.log("account     ", init.account);
console.log("models      ", init.models.map((m) => m.value).join(", "));

if (!sendTurn) {
  abort.abort();
  process.exit(0);
}

for await (const msg of q) {
  if (msg.type === "rate_limit_event") console.log("rate limit  ", msg.rate_limit_info);
  if (msg.type === "assistant") {
    const text = msg.message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    console.log("reply       ", text);
  }
  if (msg.type === "result") {
    console.log(
      "result      ",
      msg.subtype,
      "cost reported:",
      msg.total_cost_usd,
      "usage:",
      msg.usage,
    );
    break;
  }
}
abort.abort();
process.exit(0);
