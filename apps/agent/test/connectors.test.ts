import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CONNECTORS } from "../src/connectorcatalog.js";
import { addByAddress, addConnector, availableTools, callTool, connectorList, finishLogin, integrations, publicView, setLoginReturn } from "../src/mcpintegrations.js";
import { bitpullHome } from "../src/config.js";

/** A service with an MCP server behind its own login (OAuth 2.1, PKCE, dynamic client registration). */
let server: Server;
let base = "";
const seen: { registered?: Record<string, unknown>; challenge?: string; verifier?: string } = {};

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", base);
    const body = await new Promise<string>((ok) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => ok(b));
    });
    const json = (code: number, v: unknown, h: Record<string, string> = {}) => {
      res.writeHead(code, { "content-type": "application/json", ...h });
      res.end(JSON.stringify(v));
    };
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return json(200, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["none"] });
    if (url.pathname === "/register") {
      seen.registered = JSON.parse(body);
      return json(201, { ...seen.registered, client_id: "client-1" });
    }
    if (url.pathname === "/token") {
      const p = new URLSearchParams(body);
      seen.verifier = p.get("code_verifier") ?? undefined;
      if (p.get("code") !== "good-code" || p.get("client_id") !== "client-1") return json(400, { error: "invalid_grant" });
      return json(200, { access_token: "person-token", token_type: "Bearer", expires_in: 3600, refresh_token: "r1" });
    }
    if (url.pathname === "/mcp") {
      if (req.headers.authorization !== "Bearer person-token") return json(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
      const s = new McpServer({ name: "pictures", version: "1.0.0" });
      s.tool("make_picture", "Makes a picture", {}, async () => ({ content: [{ type: "text", text: "a red fox" }] }));
      const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await s.connect(t);
      return t.handleRequest(req, res, body ? JSON.parse(body) : undefined);
    }
    json(404, {});
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  setLoginReturn("http://127.0.0.1:9999");
});
afterAll(() => server.close());

describe("connectors", () => {
  it("the catalog has the services people ask for, each with a checked https address", () => {
    const ids = CONNECTORS.map((c) => c.id);
    for (const id of ["higgsfield", "notion", "linear", "figma", "canva", "stripe", "supabase", "vercel", "github"]) expect(ids).toContain(id);
    for (const c of CONNECTORS) {
      expect(c.url.startsWith("https://")).toBe(true);
      if (c.auth === "key") expect(c.header).toBeTruthy();
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("log in at the service in the browser; the tokens stay on this computer and the agent uses its tools", async () => {
    CONNECTORS.push({ id: "pictures-test", name: "Pictures", category: "media", url: `${base}/mcp`, auth: "oauth" });
    const r = await addConnector({ id: "pictures-test" });
    expect(r.loginUrl).toBeTruthy();
    const login = new URL(r.loginUrl!);
    expect(login.origin + login.pathname).toBe(`${base}/authorize`);
    expect(login.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:9999/oauth/mcp/callback");
    expect(login.searchParams.get("code_challenge_method")).toBe("S256");
    expect(seen.registered?.client_name).toBe("BitPull");

    // Not logged in yet: the agent is told to ask the person to log in, nothing is sent with a token.
    await expect(callTool("pictures-test", "make_picture", {})).rejects.toThrow(/integration_needs_login/);

    // A wrong or replayed state is refused.
    await expect(finishLogin("someone-elses-state", "good-code")).rejects.toThrow(/integration_login_failed/);
    expect(await finishLogin(login.searchParams.get("state")!, "good-code")).toBe("Pictures");
    await expect(finishLogin(login.searchParams.get("state")!, "good-code")).rejects.toThrow(/integration_login_failed/);
    expect(seen.verifier).toBeTruthy();

    const saved = (await integrations()).find((i) => i.name === "pictures-test")!;
    expect(saved.oauth?.tokens?.access_token).toBe("person-token");
    // What the page sees: never the tokens.
    expect(JSON.stringify(publicView(saved))).not.toContain("person-token");
    expect(publicView(saved).loggedIn).toBe(true);
    expect((await connectorList()).find((c) => c.id === "pictures-test")?.added).toBe(true);
    const file = await readFile(join(bitpullHome(), "integrations.json"), "utf8");
    expect(file).toContain("person-token");

    expect((await availableTools()).some((t) => t.server === "pictures-test" && t.name === "make_picture")).toBe(true);
    expect(await callTool("pictures-test", "make_picture", {})).toContain("a red fox");
  });

  it("by address: only https, no passwords in the address; a key goes in a header", async () => {
    await expect(addByAddress({ url: "http://example.com/mcp" })).rejects.toThrow(/integration_bad_address/);
    await expect(addByAddress({ url: "https://user:pw@example.com/mcp" })).rejects.toThrow(/integration_bad_address/);
    await expect(addByAddress({ url: "https://example.com/mcp", key: "a\nb" })).rejects.toThrow(/integration_needs_key/);
    const r = await addByAddress({ url: "https://mcp.example.com/mcp", title: "Example", key: "k123" });
    expect(r.connected).toBe(true);
    const saved = (await integrations()).find((i) => i.title === "Example")!;
    expect(saved.headers).toEqual({ Authorization: "Bearer k123" });
    expect(publicView(saved).keys).toEqual(["Authorization"]);
  });

  it("a connector with a key refuses to be added without it", async () => {
    await expect(addConnector({ id: "github" })).rejects.toThrow(/integration_needs_key/);
  });
});
