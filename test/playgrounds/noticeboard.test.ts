import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";

import { buildNuxt, loadNuxt } from "@nuxt/kit";
import { startPreview } from "nitro/builder";
import { join } from "pathe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const origin = "https://board.example";
const rootDir = join(import.meta.dirname, "../../playgrounds/nuxt-noticeboard");
const buildDir = join(rootDir, ".nuxt/test", randomUUID());
const outputDir = join(buildDir, "output");
const password = randomUUID();
const version = "2026-07-28";
const notice = { title: "Repair café", message: "Bring your bicycle to the workshop." };
describe("Nuxt noticeboard", () => {
  let server: Awaited<ReturnType<typeof startPreview>>;

  beforeAll(async () => {
    const nuxt = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildDir,
        typesDir: buildDir,
        nitro: {
          output: { dir: outputDir },
          database: {
            default: { connector: "sqlite", options: { path: join(buildDir, "test.sqlite") } },
          },
        },
      },
    });
    try {
      await buildNuxt(nuxt);
    } finally {
      await nuxt.close();
    }
    vi.stubEnv("BOARD_ORIGIN", origin);
    vi.stubEnv("BOARD_OPERATOR_KEY", password);
    server = await startPreview({ rootDir, outputDir });
  }, 60000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await server?.close();
    await rm(buildDir, { recursive: true, force: true });
  });

  function request(path: string, body?: object, headers: Record<string, string> = {}) {
    return server.fetch(
      new Request(origin + path, {
        method: body ? "POST" : "GET",
        headers: { origin, "content-type": "application/json", ...headers },
        body: body && JSON.stringify(body),
      }),
    );
  }

  function rpc(
    key: string,
    method: string,
    params: { name: string; arguments: object } | { taskId: string; inputResponses?: object },
    cookie = "",
  ) {
    return request(
      "/mcp",
      {
        jsonrpc: "2.0",
        id: 0,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": {
              extensions: { "io.modelcontextprotocol/tasks": {} },
            },
          },
        },
      },
      {
        "accept": "application/json, text/event-stream",
        cookie,
        "mcp-method": method,
        "mcp-protocol-version": version,
        "mcp-name": "taskId" in params ? params.taskId : params.name,
        "x-board-key": key,
      },
    );
  }

  async function operator() {
    const login = await request("/api/login", { password });
    expect(login.status).toBe(200);
    const session = login.headers.get("set-cookie")!;
    expect(session).toContain("HttpOnly");
    expect(session).toContain("Secure");
    const cookie = session.split(";", 1)[0]!;
    const desk = (path: string, body?: object) => request(`/api/${path}`, body, { cookie });
    return {
      cookie,
      desk,
      async issue(name: string): Promise<{ id: string; key: string }> {
        const response = await desk("clients", { name });
        expect(response.status).toBe(200);
        return response.json();
      },
      decide: (taskId: string, action: string) => desk("decide", { taskId, action }),
    };
  }

  async function propose(key: string): Promise<string> {
    const response = await rpc(key, "tools/call", { name: "propose", arguments: notice });
    const { result } = await response.json();
    expect(result).toMatchObject({ status: "working", resultType: "task", ttlMs: 86400000 });
    return result.taskId;
  }

  const board = async () => (await request("/api/notices")).json();
  const get = async (key: string, taskId: string) =>
    (await rpc(key, "tasks/get", { taskId })).json();

  it("keeps operator sessions and client keys separate", async () => {
    expect((await request("/api/desk")).status).toBe(401);
    expect((await request("/api/login", { password: "wrong" })).status).toBe(401);
    expect((await request("/api/clients", { name: "Guest" })).status).toBe(401);
    expect(
      (await request("/api/login", { password }, { origin: "https://other.example" })).status,
    ).toBe(403);
    const { issue, desk, cookie } = await operator();
    const { key } = await issue("Station");
    expect(
      (await rpc("", "tools/call", { name: "propose", arguments: notice }, cookie)).status,
    ).toBe(403);
    expect((await request("/api/desk", undefined, { "x-board-key": key })).status).toBe(401);
    expect((await desk("clients", { name: "Station" })).status).toBe(409);
    expect(await (await desk("desk")).text()).not.toContain(key);
  });

  it("publishes only with operator approval and preserves the result after takedown", async () => {
    const { issue, decide, desk } = await operator();
    const { key } = await issue("Repair shop");
    const taskId = await propose(key);
    const { notices } = await (await desk("desk")).json();
    expect(notices).toContainEqual(
      expect.objectContaining({ ...notice, taskId, status: "pending" }),
    );
    await rpc(key, "tasks/update", { taskId, inputResponses: { review: { action: "accept" } } });
    expect(await board()).toEqual([]);
    expect((await decide(taskId, "publish")).status).toBe(200);
    expect((await decide(taskId, "decline")).status).toBe(409);
    expect(await board()).toEqual([{ ...notice, expiresAt: expect.any(Number) }]);
    expect(await (await request("/")).text()).toContain(notice.title);
    const published = {
      result: { status: "completed", result: { structuredContent: { published: true } } },
    };
    expect(await get(key, taskId)).toMatchObject(published);
    expect((await decide(taskId, "remove")).status).toBe(200);
    await rpc(key, "tasks/cancel", { taskId });
    expect(await get(key, taskId)).toMatchObject(published);
    expect(await board()).toEqual([]);
  });

  it("distinguishes rejection from client cancellation", async () => {
    const { issue, decide } = await operator();
    const { key } = await issue("Library");
    const declined = await propose(key);
    await decide(declined, "decline");
    expect(await get(key, declined)).toMatchObject({
      result: { status: "completed", result: { isError: true } },
    });
    const cancelled = await propose(key);
    await rpc(key, "tasks/cancel", { taskId: cancelled });
    expect(await get(key, cancelled)).toMatchObject({ result: { status: "cancelled" } });
    expect((await decide(cancelled, "publish")).status).toBe(409);
  });

  it("checks ownership on every task method and cancels pending requests on revocation", async () => {
    const { issue, decide, desk } = await operator();
    const owner = await issue("School");
    const other = await issue("Museum");
    const taskId = await propose(owner.key);
    const methods = ["tasks/get", "tasks/cancel", "tasks/update"];
    const params = { taskId, inputResponses: { review: { action: "accept" } } };
    for (const method of methods) {
      const denied = await rpc(other.key, method, params);
      expect(await denied.json()).toMatchObject({
        error: { code: -32602, message: "Unknown task" },
      });
    }
    expect(await get(owner.key, taskId)).toMatchObject({ result: { status: "working" } });
    expect((await desk("revoke", { id: owner.id })).status).toBe(200);
    expect(
      (await rpc(owner.key, "tools/call", { name: "propose", arguments: notice })).status,
    ).toBe(403);
    for (const method of methods) expect((await rpc(owner.key, method, params)).status).toBe(403);
    expect((await decide(taskId, "publish")).status).toBe(409);
    expect(await board()).toEqual([]);
  });
});
