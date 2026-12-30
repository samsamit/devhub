// A minimal fake OAuth-protected MCP server over HTTP, on 127.0.0.1 only, for
// the manual MCP check (main.ts). Without its token every request is a 401, so
// the server lists as needs-auth. Throwaway: "acme" is a made-up name.
//
//   node fake-oauth-mcp.ts [port]

import http from "node:http";

const port = Number(process.argv[2]) || 47105;
const base = `http://127.0.0.1:${port}`;
const TOKEN = "scratch-token";

const json = (
  res: http.ServerResponse,
  code: number,
  body: unknown,
  h: http.OutgoingHttpHeaders = {},
) => {
  res.writeHead(code, { "content-type": "application/json", ...h });
  res.end(JSON.stringify(body));
};

http
  .createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", base);
    if (process.env.FAKE_LOG) console.error("REQ", req.method, u.pathname);
    let body = "";
    for await (const chunk of req) body += String(chunk);
    if (u.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    }
    if (u.pathname.startsWith("/.well-known/")) {
      return json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    }
    if (u.pathname === "/authorize") {
      // The browser's step: approve at once and go back to where the CLI listens.
      const back = new URL(u.searchParams.get("redirect_uri") ?? "");
      back.searchParams.set("code", "scratch-code");
      back.searchParams.set("state", u.searchParams.get("state") ?? "");
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (u.pathname === "/token") {
      return json(res, 200, {
        access_token: TOKEN,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: "scratch-refresh",
      });
    }
    if (u.pathname === "/register") {
      return json(res, 201, {
        ...JSON.parse(body || "{}"),
        client_id: "scratch-client",
        token_endpoint_auth_method: "none",
      });
    }
    if (u.pathname === "/mcp") {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        return json(
          res,
          401,
          { error: "unauthorized" },
          {
            "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
          },
        );
      }
      const m = JSON.parse(body || "{}");
      if (req.method !== "POST") {
        res.writeHead(405);
        return res.end();
      }
      if (m.method === "initialize") {
        return json(res, 200, {
          jsonrpc: "2.0",
          id: m.id,
          result: {
            protocolVersion: m.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "acme-fake", version: "1.0.0" },
          },
        });
      }
      if (m.method === "tools/list") {
        return json(res, 200, {
          jsonrpc: "2.0",
          id: m.id,
          result: {
            tools: [{ name: "ping", description: "Replies pong", inputSchema: { type: "object" } }],
          },
        });
      }
      if (m.id === undefined) {
        res.writeHead(202);
        return res.end();
      }
      return json(res, 200, { jsonrpc: "2.0", id: m.id, result: {} });
    }
    res.writeHead(404);
    res.end();
  })
  .listen(port, "127.0.0.1", () => console.error("fake OAuth MCP server on", base));
