import { H3 } from "h3";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  defineMCP,
  defineMCPPlugin,
  defineTool,
  extensionResult,
  MCPRequestError,
} from "../../src/core/index.ts";

const version = "2026-07-28";
const id = "com.example/builds";
function post(
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  signedIn = false,
) {
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientInfo": { name: "consumer", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": { extensions: { [id]: {} } },
  };
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "accept": "application/json, text/event-stream",
      "mcp-method": method,
      "mcp-protocol-version": version,
      ...(name !== undefined && { "mcp-name": name }),
      ...(signedIn && { authorization: "Bearer example" }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 0, method, params: { _meta, ...params } }),
  };
}

describe("protocol plugins", () => {
  it("keeps checked routing and client metadata private to each protocol observer", async () => {
    let originalSignal: AbortSignal | undefined;
    const server = defineMCP()
      .tool("first", defineTool({ handler: () => 1 }))
      .tool("second", defineTool({ handler: () => 2 }))
      .useProtocol(({ params, clientCapabilities, signal }) => {
        originalSignal = signal;
        Object.assign(params, { name: "second" });
        Object.assign(clientCapabilities, { extensions: {} });
      })
      .useProtocol(({ params, meta, clientCapabilities, signal }) => {
        expect(params._meta).toBe(meta);
        expect(meta["io.modelcontextprotocol/clientCapabilities"]).toBe(clientCapabilities);
        expect(clientCapabilities.extensions).toEqual({ [id]: {} });
        expect(signal).toBe(originalSignal);
      });
    const response = await server.request("/", post("tools/call", { name: "first" }, "first"));
    expect(await response.json()).toMatchObject({ result: { structuredContent: 1 } });
  });

  it("rejects intermediate and task creation results on extension methods", async () => {
    for (const resultType of ["input_required", "task"]) {
      const server = defineMCP().extension(id, {
        methods: {
          "builds/get": { handler: () => ({ resultType, requestState: "pending" }) },
        },
      });
      const response = await server.request("/", post("builds/get"));
      expect(await response.json()).toMatchObject({ error: { code: -32603 } });
    }
  });

  it("publishes only installed settings, dispatches methods and checks mirrors before plugins", async () => {
    const seen: string[] = [];
    const builds = defineMCPPlugin((host, { queue }: { queue: string }) =>
      host.extension(id, {
        settings: { history: true },
        methods: {
          "builds/get": {
            nameParam: "buildId",
            handler(call, event) {
              expect(call.id).toBe(0);
              expect(call.clientCapabilities.extensions).toEqual({ [id]: {} });
              expect(call.meta["io.modelcontextprotocol/protocolVersion"]).toBe(version);
              expect(event.req.bodyUsed).toBe(true);
              return {
                resultType: "complete",
                queue,
                build: call.params.buildId,
                _meta: { "com.example/rev": 2 },
              };
            },
          },
        },
      }),
    );
    const serverInfo = { name: "ci", version: "1" };
    const server = defineMCP({ serverInfo })
      .register(builds({ queue: "private" }))
      .useProtocol(async (call, _event, next) => {
        seen.push(call.method);
        return next();
      });
    const discover = await server.request("/", post("server/discover"));
    expect(await discover.json()).toMatchObject({
      result: { capabilities: { extensions: { [id]: { history: true } } } },
    });
    for (const name of [undefined, "wrong"]) {
      const bad = await server.request("/", post("builds/get", { buildId: "42" }, name));
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({ error: { code: -32020 } });
    }
    const res = await server.request("/", post("builds/get", { buildId: "42" }, "=?base64?NDI=?="));
    expect(await res.json()).toEqual({
      jsonrpc: "2.0",
      id: 0,
      result: {
        resultType: "complete",
        queue: "private",
        build: "42",
        _meta: { "com.example/rev": 2, "io.modelcontextprotocol/serverInfo": serverInfo },
      },
    });
    expect(seen).toEqual(["server/discover", "builds/get"]);
    expect((await defineMCP().request("/", post("builds/get"))).status).toBe(404);
  });

  it("checks raw tool parameter mirrors before protocol middleware", async () => {
    const guard = vi.fn<() => void>();
    const server = defineMCP()
      .useProtocol(guard)
      .tool(
        "build",
        defineTool({
          validate: { input: z.object({ ref: z.string().meta({ "x-mcp-header": "Ref" }) }) },
          handler: () => "done",
        }),
      );
    const request = post("tools/call", { name: "build", arguments: { ref: "main" } }, "build");
    const bad = await server.request("/", request);
    expect(bad.status).toBe(400);
    expect(guard).not.toHaveBeenCalled();
    const ok = await server.request("/", {
      ...request,
      headers: { ...request.headers, "mcp-param-ref": "main" },
    });
    expect(ok.status).toBe(200);
    expect(guard).toHaveBeenCalledOnce();
  });

  it("allows discovery, challenges only protected calls before work and preserves the native guard", async () => {
    const run = vi.fn<() => string>(() => "done");
    const plugin = defineMCPPlugin((host, { status }: { status: 401 | 403 }) =>
      host.useProtocol((call, event) => {
        if (
          call.method !== "tools/call" ||
          call.params.name !== "deploy" ||
          event.req.headers.has("authorization")
        )
          return;
        event.res.errHeaders.set("WWW-Authenticate", 'Bearer realm="example"');
        throw new MCPRequestError(1001, "Access required", { status });
      }),
    );
    for (const status of [401, 403] as const) {
      const server = defineMCP()
        .register(plugin({ status }))
        .tool(
          "deploy",
          defineTool({
            middleware: [
              (_call, event) => {
                if (!event.req.headers.has("authorization")) throw new Error("Denied");
              },
            ],
            handler: run,
          }),
        );
      const app = new H3().all("/mcp", server.endpoint);
      const listing = await app.request("/mcp", post("tools/list"));
      expect(await listing.json()).toMatchObject({ result: { tools: [{ name: "deploy" }] } });
      const params = { name: "deploy" };
      const mismatch = await app.request("/mcp", post("tools/call", params, "other"));
      expect(mismatch.status).toBe(400);
      const denied = await app.request("/mcp", post("tools/call", params, "deploy"));
      expect(denied.status).toBe(status);
      expect(denied.headers.get("www-authenticate")).toBe('Bearer realm="example"');
      expect(await denied.json()).toMatchObject({
        error: { code: 1001, message: "Access required" },
      });
      await expect(server.callTool("deploy", {})).rejects.toThrow("Denied");
      expect(run).not.toHaveBeenCalled();
      const ok = await app.request("/mcp", post("tools/call", params, "deploy", true));
      expect(await ok.json()).toMatchObject({ result: { content: [{ text: "done" }] } });
      expect(ok.headers.has("www-authenticate")).toBe(false);
      expect(run).toHaveBeenCalledOnce();
      run.mockClear();
    }
  });

  it("streams only on notification and keeps declared errors distinct from exceptions", async () => {
    const server = defineMCP().extension(id, {
      methods: {
        "builds/watch": {
          async handler({ params, notify, signal }) {
            if (params.error === "known")
              throw new MCPRequestError(-32602, "Invalid build", { data: { field: "build" } });
            if (params.error) throw new Error("private");
            signal.throwIfAborted();
            await notify("notifications/builds/changed", { state: "done" });
            return { resultType: "complete" };
          },
        },
      },
    });
    for (const [error, expected] of [
      ["known", { code: -32602, data: { field: "build" } }],
      ["other", { code: -32603 }],
    ] as const) {
      const r = await server.request("/", post("builds/watch", { error }));
      expect(await r.json()).toMatchObject({ error: expected });
    }
    const stream = await server.request("/", post("builds/watch"));
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    expect(await stream.text()).toMatch(/notifications\/builds\/changed.*complete/s);
  });

  it("checks progress tokens and ordering before forwarding extension notifications", async () => {
    const server = defineMCP().extension(id, {
      methods: {
        "builds/run": {
          async handler({ notify, params }) {
            const update = () =>
              notify("notifications/progress", { progressToken: 0, progress: 1 });
            if (params.change)
              await notify("notifications/resources/updated", { uri: "repo://private/guide" });
            await update();
            await update();
            return { resultType: "complete" };
          },
        },
      },
    });
    const run = (progressToken?: number, change = false) =>
      server.request(
        "/",
        post("builds/run", {
          change,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": {},
            progressToken,
          },
        }),
      );
    for (const response of [await run(), await run(1), await run(0, true)]) {
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toMatchObject({ error: { code: -32603 } });
    }
    const stream = await run(0);
    expect(stream.headers.get("x-accel-buffering")).toBe("no");
    const frames = await stream.text();
    expect(frames.match(/notifications\/progress/g)).toHaveLength(1);
    expect(frames).toContain('"code":-32603');
  });

  it("propagates reader cancellation to the extension handler", async () => {
    const stopped = Promise.withResolvers<void>();
    const server = defineMCP().extension(id, {
      methods: {
        "builds/watch": {
          async handler({ notify, signal }) {
            signal.addEventListener("abort", () => stopped.resolve(), { once: true });
            await notify("notifications/builds/changed", { state: "running" });
            await stopped.promise;
            return { resultType: "complete" };
          },
        },
      },
    });
    const response = await server.request("/", post("builds/watch"));
    const reader = response.body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    await stopped.promise;
  });

  it("rejects results whose discriminator disappears during serialization", async () => {
    class Hidden {
      get resultType() {
        return "complete";
      }
    }
    for (const result of [new Hidden(), { resultType: "complete", toJSON: () => null }]) {
      const server = defineMCP().extension(id, {
        methods: { "builds/get": { handler: () => result } },
      });
      const response = await server.request("/", post("builds/get"));
      expect(await response.json()).toMatchObject({ error: { code: -32603 } });
    }
  });

  it("keeps extension cursors separate from similarly named list fields", async () => {
    const tool = defineTool({ handler: () => "done" });
    const server = defineMCP({ pageSize: 1, tools: { first: tool, second: tool } }).extension(id, {
      methods: { tools: { handler: ({ page }) => ({ resultType: "complete", ...page([1, 2]) }) } },
    });
    const { result } = await (await server.request("/", post("tools"))).json();
    const response = await server.request("/", post("tools/list", { cursor: result.nextCursor }));
    expect(await response.json()).toMatchObject({ error: { code: -32602 } });
  });

  it("does not start an extension after cancellation while protocol middleware is pending", async () => {
    const controller = new AbortController();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const handler = vi.fn<() => { resultType: string }>(() => ({ resultType: "complete" }));
    const server = defineMCP()
      .extension(id, { methods: { "builds/get": { handler } } })
      .useProtocol(() => {
        entered.resolve();
        return release.promise;
      });
    const response = server.request("/", { ...post("builds/get"), signal: controller.signal });
    await entered.promise;
    controller.abort();
    release.resolve();
    await response;
    expect(handler).not.toHaveBeenCalled();
  });

  it("reserves task outcomes for the Tasks extension", async () => {
    const server = defineMCP()
      .extension(id, {})
      .tool(
        "build",
        defineTool({
          handler: () => extensionResult(id, () => ({ resultType: "task" })),
        }),
      );
    await expect(
      server.callTool("build", {}, { clientCapabilities: { extensions: { [id]: {} } } }),
    ).rejects.toThrow(/task/);
  });

  it("enforces the assigned MCP codes, HTTP status and error data", async () => {
    const server = defineMCP().extension(id, {
      methods: {
        "builds/get": {
          handler() {
            throw new MCPRequestError(-32021, "Missing capability", {
              data: { requiredCapabilities: { elicitation: { form: {} } } },
            });
          },
        },
      },
    });
    const response = await server.request("/", post("builds/get"));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: -32021, data: { requiredCapabilities: { elicitation: { form: {} } } } },
    });
    expect(new MCPRequestError(-32020, "Mismatch").status).toBe(400);
    expect(
      new MCPRequestError(-32022, "Unsupported", {
        data: { requested: "other", supported: [version] },
      }).status,
    ).toBe(400);
    expect(() => new MCPRequestError(-32020, "Mismatch", { status: 200 })).toThrow(/400/);
    for (const code of [-32021, -32022])
      expect(() => new MCPRequestError(code, "Missing data")).toThrow(/data/);
    for (const code of [-32700, -32603, -32099, -32023, -32019, -32000, -32002, -32042, 1.5])
      expect(() => new MCPRequestError(code, "invalid")).toThrow(/MCP error code/);
  });

  it("refuses ambiguous protocol ownership, including a mounted child's global hooks", () => {
    const method = { handler: () => ({ resultType: "complete" }) };
    for (const key of [
      "server/discover",
      "tools/call",
      "rpc.reserved",
      "tasks/get",
      "tasks/other",
      "skills/list",
      "skills/other",
      "resources/directory/read",
    ]) {
      expect(() =>
        defineMCP()
          .extension(id, { methods: { [key]: method } })
          .freeze(),
      ).toThrow(/method/);
    }
    expect(() => defineMCP().extension("missing-prefix", {}).freeze()).toThrow(/identifier/);
    expect(() => defineMCP().extension(id, {}).extension(id, {}).freeze()).toThrow(/Duplicate/);
    const methods = { "builds/get": method };
    expect(() =>
      defineMCP().extension(id, { methods }).extension("org.example/other", { methods }).freeze(),
    ).toThrow(/method/);
    expect(() => defineMCP().mount("child", defineMCP().extension(id, {}))).toThrow(/root/);
    expect(() =>
      defineMCP().mount(
        "child",
        defineMCP().useProtocol(() => {}),
      ),
    ).toThrow(/root/);
    const server = defineMCP().freeze();
    expect(() => server.extension(id, {})).toThrow(/frozen/);
    expect(() => server.useProtocol(() => {})).toThrow(/frozen/);
  });
});
