import { createHash, randomBytes } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { createEditor } from "../../playgrounds/h3-editor/src/app.ts";

const issuer = "https://editor.example";
const resource = `${issuer}/mcp`;
const metadata = `${issuer}/.well-known/oauth-protected-resource/mcp`;
const client = "writing-app";
const callback = "http://127.0.0.1:49153/callback";
const password = "test-password";
const basic = `Basic ${btoa(`editor:${password}`)}`;

async function editor() {
  const app = await createEditor({
    EDITOR_ORIGIN: issuer,
    EDITOR_PASSWORD: password,
    SESSION_PASSWORD: randomBytes(32).toString("base64"),
    OAUTH_CLIENT_ID: client,
    OAUTH_REDIRECT_URI: "http://127.0.0.1/callback",
  });
  const verifier = randomBytes(32).toString("base64url");
  const query = {
    client_id: client,
    redirect_uri: callback,
    resource,
    response_type: "code",
    state: "client-state",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
  const authorize = `${issuer}/oauth/authorize`;

  function request(params: Record<string, string>, headers: Record<string, string> = {}) {
    return app.request(`${authorize}?${new URLSearchParams({ ...query, ...params })}`, { headers });
  }

  async function consent(scope: string) {
    const page = await request({ scope }, { authorization: basic });
    expect(page.status).toBe(200);
    const cookie = page.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-editor=") && !value.startsWith("__Host-editor=;"))!
      .split(";")[0]!;
    const value = /name="consent" value="([^"]+)"/.exec(await page.text())![1]!;
    function submit(decision: string, origin = issuer, session = cookie) {
      return app.request(authorize, {
        method: "POST",
        headers: { origin, cookie: session },
        body: new URLSearchParams({ consent: value, decision }),
      });
    }
    return { cookie, submit };
  }

  async function grant(scope: string) {
    const { submit } = await consent(scope);
    const response = await submit("allow");
    expect(response.status).toBe(303);
    const url = new URL(response.headers.get("location")!);
    expect(url.origin + url.pathname).toBe(callback);
    expect(url.searchParams.get("state")).toBe(query.state);
    expect(url.searchParams.get("iss")).toBe(issuer);
    return url.searchParams.get("code")!;
  }

  function exchange(code: string, params: Record<string, string> = {}) {
    return app.request(`${issuer}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client,
        redirect_uri: callback,
        resource,
        code,
        code_verifier: verifier,
        ...params,
      }),
    });
  }

  function call(name?: string, headers: Record<string, string> = {}) {
    const method = name ? "tools/call" : "tools/list";
    const version = "2026-07-28";
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientCapabilities": {},
      "progressToken": 0,
    };
    return app.request(resource, {
      method: "POST",
      headers: {
        "mcp-method": method,
        "mcp-protocol-version": version,
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
        ...(name && { "mcp-name": name }),
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { name, _meta } }),
    });
  }
  return { app, request, consent, grant, exchange, call };
}

describe("editor OAuth", () => {
  it("requires HTTPS for the issuer even on loopback", async () => {
    await expect(createEditor({ EDITOR_ORIGIN: "http://localhost:8000" })).rejects.toThrow(/HTTPS/);
  });

  it("keeps the editor cookie off the client's callback even when the ports differ", async () => {
    await expect(
      createEditor({
        EDITOR_ORIGIN: "https://127.0.0.1:8000",
        EDITOR_PASSWORD: password,
        SESSION_PASSWORD: randomBytes(32).toString("base64"),
        OAUTH_CLIENT_ID: client,
        OAUTH_REDIRECT_URI: callback,
      }),
    ).rejects.toThrow(/different host/);
  });

  it("keeps protected tools visible and challenges before any progress", async () => {
    const { app, call, consent } = await editor();
    expect((await (await call()).json()).result.tools).toMatchObject([
      { name: "whoami" },
      { name: "drafts.list" },
      { name: "drafts.report" },
    ]);
    const { cookie } = await consent("drafts:list");
    expect(await (await call("whoami", { cookie })).json()).toMatchObject({
      result: { content: [{ text: "guest" }] },
    });
    const response = await call("drafts.report", { cookie });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${metadata}", scope="drafts:report"`,
    );
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await (await app.request(metadata)).json()).toMatchObject({
      resource,
      authorization_servers: [issuer],
    });
    const invalid = await call("drafts.report", { authorization: "Bearer invalid" });
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("steps up from a filename listing to a streamed report", async () => {
    const { grant, exchange, call } = await editor();
    const token = await exchange(await grant("drafts:list"));
    expect(token.headers.get("cache-control")).toBe("no-store");
    const headers = { authorization: `Bearer ${(await token.json()).access_token}` };
    expect(await (await call("whoami", headers)).json()).toMatchObject({
      result: { content: [{ text: "editor" }] },
    });
    expect((await call("drafts.list", headers)).status).toBe(200);
    const denied = await call("drafts.report", headers);
    expect(denied.status).toBe(403);
    expect(denied.headers.get("www-authenticate")).toContain(
      'error="insufficient_scope", scope="drafts:report"',
    );
    const upgraded = await exchange(await grant("drafts:list drafts:report"));
    const report = await call("drafts.report", {
      authorization: `Bearer ${(await upgraded.json()).access_token}`,
    });
    expect(report.headers.has("www-authenticate")).toBe(false);
    expect(await report.text()).toMatch(/notifications\/progress.*structuredContent/s);
  });

  it("binds a one-time consent to the browser and redirects only to the registered callback", async () => {
    const { request, consent } = await editor();
    expect((await request({})).status).toBe(401);
    const invalid = await request({ redirect_uri: "https://other.example/callback" });
    expect(invalid.status).toBe(400);
    expect(invalid.headers.has("location")).toBe(false);
    const { submit } = await consent("drafts:list");
    expect((await submit("allow", "https://other.example")).status).toBe(403);
    const denied = new URL((await submit("deny")).headers.get("location")!);
    expect(denied.searchParams.get("error")).toBe("access_denied");
    expect(denied.searchParams.has("code")).toBe(false);
    expect((await submit("allow")).status).toBe(400);
    const other = await consent("drafts:list");
    expect((await other.submit("allow", issuer, "")).status).toBe(400);
  });

  it("checks S256, the client, the resource and the actual callback before issuing one token", async () => {
    const { grant, exchange } = await editor();
    const mismatches: Record<string, string>[] = [
      { code_verifier: "a".repeat(43) },
      { client_id: "other" },
      { resource: issuer },
      { redirect_uri: "http://127.0.0.1:49154/callback" },
    ];
    for (const params of mismatches) {
      const denied = await exchange(await grant("drafts:list"), params);
      expect(denied.status).toBe(400);
      expect(await denied.json()).not.toHaveProperty("access_token");
    }
    const code = await grant("drafts:list");
    const attempts = await Promise.all([exchange(code), exchange(code)]);
    expect(attempts.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 400]);
  });

  it("expires authorization codes and access tokens independently", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { grant, exchange, call } = await editor();
      const token = await (await exchange(await grant("drafts:list"))).json();
      const code = await grant("drafts:list");
      const headers = { authorization: `Bearer ${token.access_token}` };
      vi.setSystemTime(Date.now() + 61000);
      expect((await exchange(code)).status).toBe(400);
      expect((await call("drafts.list", headers)).status).toBe(200);
      vi.setSystemTime(Date.now() + 240000);
      const expired = await call("drafts.list", headers);
      expect(expired.status).toBe(401);
      expect(expired.headers.get("www-authenticate")).toContain('error="invalid_token"');
    } finally {
      vi.useRealTimers();
    }
  });
});
