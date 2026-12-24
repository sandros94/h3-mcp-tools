import { H3, H3Event, toRequest, useSession } from "h3";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import * as mini from "zod/mini";

import {
  MCPToolError,
  defineMCP,
  defineMCPHandler,
  defineMCPPlugin,
  definePrompt,
  defineTool,
  toolResult,
} from "../../src/core/index.ts";
import type { JSONSchemaDocument, MCP } from "../../src/core/index.ts";

const version = "2026-07-28";
const prefix = "io.modelcontextprotocol/";
const metadata = { [prefix + "protocolVersion"]: version, [prefix + "clientCapabilities"]: {} };
const serverInfo = { name: "tracker", version: "1" };
function post(
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
  id: unknown = 0,
) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "accept": "application/json, text/event-stream",
      "mcp-method": method,
      "mcp-protocol-version": version,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", method, params: { _meta: metadata, ...params }, id }),
  };
}
const params = { name: "lookup", arguments: { id: "007" } };
const mirrors = { "mcp-name": "lookup", "mcp-param-issue": "007" };

describe("HTTP request policy", () => {
  const url = "https://server.example";
  const client = "https://client.example";
  const discover = (origin?: string) =>
    post("server/discover", {}, origin === undefined ? {} : { origin });

  it("accepts missing Origin but never derives browser trust from the request URL", async () => {
    const server = defineMCP();
    expect((await server.request(url, discover())).status).toBe(200);
    for (const origin of [url, client, "null", ""]) {
      const response = await server.request(url, discover(origin));
      expect(response.status).toBe(403);
      expect(response.headers.get("vary")).toMatch(/origin/i);
    }
  });

  it("checks the destination and Origin independently before reading the body or invoking middleware", async () => {
    const seen = vi.fn<() => void>();
    const server = defineMCP({
      allowedHosts: ["server.example", "localhost:8080", "[::1]:8080"],
      origin: { allow: [url, client], allowMissing: false },
    }).useProtocol(() => {
      seen();
    });
    for (const target of [
      "https://other.example",
      "https://server.example:8080",
      "http://localhost",
    ]) {
      const req = new Request(target, discover(client));
      req.headers.set("x-forwarded-host", "server.example");
      expect((await server.fetch(req)).status).toBe(403);
      expect(req.bodyUsed).toBe(false);
    }
    expect((await server.request(url, discover())).status).toBe(403);
    for (const origin of [`${client}/other`, `${client}.other`, `${client}, ${url}`, "null"]) {
      expect((await server.request(url, discover(origin))).status).toBe(403);
    }
    expect(seen).not.toHaveBeenCalled();
    for (const target of [url, "http://localhost:8080", "http://[::1]:8080"]) {
      const response = await server.request(target, discover(client));
      expect(response.status).toBe(200);
      expect(response.headers.get("vary")).toMatch(/origin/i);
    }
    expect((await server.request(url, discover(url))).status).toBe(200);
    expect(seen).toHaveBeenCalledTimes(4);
  });

  it("disables only the Origin check and treats an empty host list as deny all", async () => {
    const server = defineMCP({ allowedHosts: ["server.example"], origin: false });
    expect((await server.request(url, discover(client))).status).toBe(200);
    expect((await server.request(client, discover(client))).status).toBe(403);
    expect((await defineMCP({ allowedHosts: [] }).request(url, discover())).status).toBe(403);
  });

  it("checks additional browser origins only after an allowlist miss", async () => {
    const validate = vi.fn<(origin: string) => boolean>((origin) => origin === client);
    const server = defineMCP({ origin: { allow: [url], validate } });
    expect((await server.request(url, discover(url))).status).toBe(200);
    expect((await server.request(url, discover())).status).toBe(200);
    expect(validate).not.toHaveBeenCalled();
    expect((await server.request(url, discover(client))).status).toBe(200);
    expect((await server.request(url, discover("https://other.example"))).status).toBe(403);
    expect(validate).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid deployment settings on freeze", () => {
    for (const host of ["", "*", url, "user@server.example", "server.example/path"]) {
      expect(() => defineMCP({ allowedHosts: [host] }).freeze()).toThrow(/allowedHosts/);
    }
    for (const origin of ["*", client + "/path", "https://user@client.example", "file:///tmp"]) {
      expect(() => defineMCP({ origin: { allow: [origin] } }).freeze()).toThrow(/origin.allow/);
    }
  });
});

describe("defineMCP", () => {
  it("infers inline calls from the tool input and prompt descriptors", async () => {
    const validate = { input: z.object({ id: z.string().transform(Number) }) };
    const descriptors = { id: { required: true } } as const;
    const server = defineMCP()
      .tool("lookup", {
        validate,
        middleware: [
          (call, _event, next) => {
            expectTypeOf(call.arguments.id).toBeNumber();
            return next();
          },
        ],
        handler: (call) => call.arguments.id,
      })
      .prompt("summary", {
        arguments: descriptors,
        handler(call) {
          expectTypeOf(call.arguments.id).toBeString();
          return [{ role: "user", content: { type: "text", text: call.arguments.id } }];
        },
      });
    const result = await server.callTool("lookup", { id: "42" });
    expect.assert(result.resultType === "complete");
    expectTypeOf(result.structuredContent).toEqualTypeOf<number | undefined>();
    expect(result.structuredContent).toBe(42);
    expect(await server.getPrompt("summary", { id: "42" })).toMatchObject({
      messages: [{ content: { text: "42" } }],
    });

    const wrong = (call: { arguments: { id: string } }) => call.arguments.id.toUpperCase();
    // @ts-expect-error The schema transforms the string before calling the handler.
    defineMCP().tool("broken", { validate, handler: wrong });
    // @ts-expect-error Middleware gets the transformed arguments too.
    defineMCP().tool("broken", { validate, handler: () => "", middleware: [wrong] });
    const numeric = (_call: { arguments: { id: number } }) => [];
    // @ts-expect-error Prompt arguments are strings.
    defineMCP().prompt("broken", { arguments: descriptors, handler: numeric });
    // @ts-expect-error Constructor handlers must accept the same transformed arguments.
    defineMCP({ tools: { broken: { validate, handler: wrong } } });
    const name: string = "computed";
    // @ts-expect-error Even a computed key has a known schema and handler.
    defineMCP({ tools: { [name]: { validate, handler: wrong } } });
    // @ts-expect-error HTTP-only middleware must accept the transformed arguments too.
    defineMCPHandler({ tools: { broken: { validate, handler: () => "", middleware: [wrong] } } });
    const broken = { arguments: descriptors, handler: numeric };
    // @ts-expect-error Neither form accepts numeric prompt arguments.
    defineMCP({ prompts: { broken } });
    // @ts-expect-error The HTTP-only helper uses the same prompt contract.
    defineMCPHandler({ prompts: { broken } });
  });

  it("infers each constructor entry independently, including middleware and completions", async () => {
    const server = defineMCP({
      tools: {
        lookup: {
          validate: { input: z.object({ id: z.string().transform(Number) }) },
          middleware: [
            (call, _event, next) => {
              expectTypeOf(call.arguments.id).toBeNumber();
              return next();
            },
          ],
          handler: (call) => ({ id: call.arguments.id }),
        },
        ping: { handler: () => true },
      },
      prompts: {
        summary: {
          arguments: { id: { required: true }, style: {} },
          complete(call) {
            expectTypeOf(call.argument.name).toEqualTypeOf<"id" | "style">();
            return { values: [] };
          },
          handler(call) {
            expectTypeOf(call.arguments.id).toBeString();
            expectTypeOf(call.arguments.style).toEqualTypeOf<string | undefined>();
            return [];
          },
        },
        ignored: { arguments: { id: { required: true } }, handler: () => [] },
      },
    });
    const result = await server.callTool("lookup", { id: "42" });
    expect.assert(result.resultType === "complete");
    expectTypeOf(result.structuredContent).toEqualTypeOf<{ id: number } | undefined>();
    const ping = await server.callTool("ping", {});
    expect.assert(ping.resultType === "complete");
    expectTypeOf(ping.structuredContent).toEqualTypeOf<boolean | undefined>();
    expect(result.structuredContent).toEqual({ id: 42 });
    await server.getPrompt("summary", { id: "42" });
    // @ts-expect-error Required arguments come from descriptors, not the handler's parameters.
    await expect(server.getPrompt("ignored", {})).rejects.toMatchObject({ code: -32602 });
  });

  it("rejects non-ASCII method and version headers even when they match the body", async () => {
    const server = defineMCP();
    for (const [method, revision] of [
      ["méthode", version],
      ["server/discover", "révision"],
    ] as const) {
      const response = await server.request(
        "/",
        post(
          method,
          {
            _meta: { ...metadata, [prefix + "protocolVersion"]: revision },
          },
          { "mcp-protocol-version": revision },
        ),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ id: 0, error: { code: -32020 } });
    }
  });

  it("isolates filters on nested mounts and paginates after each branch selects entries", async () => {
    const tool = defineTool({ handler: () => 1 });
    const leaf = defineMCP({
      tools: { first: tool, second: tool },
      listTools: (entries) => entries.slice(0, 1),
    });
    const child = defineMCP().mount("leaf", leaf);
    const root = defineMCP({ pageSize: 1 }).mount("a", child).mount("b", child);

    const first = await (await root.request("/", post("tools/list"))).json();
    expect(first.result.tools).toMatchObject([{ name: "a.leaf.first" }]);
    expect(first.result.nextCursor).toBeTypeOf("string");
    const second = await root.request("/", post("tools/list", { cursor: first.result.nextCursor }));
    expect(await second.json()).toMatchObject({ result: { tools: [{ name: "b.leaf.first" }] } });
  });

  it("snapshots public arguments and schemas without freezing application definitions", async () => {
    const field = { "type": "string", "x-mcp-header": "Issue" };
    const jsonSchema = { type: "object", properties: { id: field } };
    const argument = { required: true, internalId: "private" };
    const server = defineMCP({
      tools: {
        lookup: defineTool({
          validate: { input: { schema: z.object({ id: z.string() }), jsonSchema } },
          handler: () => "found",
        }),
      },
      prompts: { review: definePrompt({ arguments: { issue: argument }, handler: () => [] }) },
      listTools(entries) {
        Reflect.set(entries[0]!.inputSchema.properties as object, "id", { type: "number" });
        return entries;
      },
    }).freeze();
    field["x-mcp-header"] = "Ticket";
    argument.required = false;

    const listing = await server.request("/", post("tools/list"));
    expect(await listing.json()).toMatchObject({
      result: { tools: [{ inputSchema: { properties: { id: { "x-mcp-header": "Issue" } } } }] },
    });
    const prompts = await (await server.request("/", post("prompts/list"))).json();
    expect(prompts.result.prompts[0].arguments).toEqual([{ name: "issue", required: true }]);
    await expect(server.getPrompt("review", {})).rejects.toMatchObject({ code: -32602 });
  });

  it("keeps explicit keys ahead of file names for tools and prompts", async () => {
    const lookup = defineTool({ name: "file.tool", handler: (call) => call.name });
    const summary = definePrompt({
      name: "file.prompt",
      handler: (call) => [{ role: "user", content: { type: "text", text: call.name } }],
    });
    const server = defineMCP({ tools: { lookup } }).prompt("summary", summary);

    expectTypeOf(server.callTool<"file.tool">)
      .parameter(0)
      .toBeNever();
    expectTypeOf(server.getPrompt<"file.prompt">)
      .parameter(0)
      .toBeNever();
    expect(await server.callTool("lookup", {})).toMatchObject({ content: [{ text: "lookup" }] });
    expect(await server.getPrompt("summary", {})).toMatchObject({
      messages: [{ content: { text: "summary" } }],
    });
    expect(() => defineMCP().tool("", lookup).freeze()).toThrow(/tool name/);
    expect(() => defineMCP().prompt("", summary).freeze()).toThrow(/prompt name/);
  });

  it("serves discovery, checks raw mirrored values and shares tool transforms with native calls", async () => {
    const log: string[] = [];
    const lookup = defineTool({
      validate: {
        input: z
          .object({ id: z.string().regex(/^\d+$/).meta({ "x-mcp-header": "Issue" }) })
          .transform((v) => {
            log.push("input");
            return Number(v.id);
          }),
        output: z
          .string()
          .transform((v) => {
            log.push("output");
            return Number(v);
          })
          .pipe(z.number().int()),
      },
      middleware: [
        async (call, event, next) => {
          log.push("before " + call.arguments);
          expect(event).toBeInstanceOf(H3Event);
          const result = await next();
          log.push("after");
          return result;
        },
      ],
      handler(call, event) {
        log.push(call.name + " " + event.url.pathname);
        return String(call.arguments);
      },
    });
    const mcp = defineMCP({ serverInfo, tools: { lookup } });
    const app = new H3().all("/mcp", mcp.endpoint);
    const discover = await app.request("/mcp", post("server/discover"));
    expect(await discover.json()).toMatchObject({
      id: 0,
      result: {
        resultType: "complete",
        supportedVersions: [version],
        capabilities: { tools: {} },
        ttlMs: 0,
        cacheScope: "private",
        _meta: { [prefix + "serverInfo"]: serverInfo },
      },
    });
    const list = await mcp.request("/", post("tools/list"));
    expect(await list.json()).toMatchObject({
      result: {
        tools: [
          {
            name: "lookup",
            inputSchema: { type: "object", properties: { id: { "x-mcp-header": "Issue" } } },
            outputSchema: { type: "integer" },
          },
        ],
      },
    });
    const mismatches: Record<string, string>[] = [
      { "mcp-param-issue": "7" },
      { "mcp-name": "other" },
      { "mcp-method": "other" },
    ];
    for (const override of mismatches) {
      const denied = await mcp.request(
        "/",
        post("tools/call", params, { ...mirrors, ...override }),
      );
      expect(denied.status).toBe(400);
      expect(await denied.json()).toMatchObject({ id: 0, error: { code: -32020 } });
    }
    expect(log).toEqual([]);
    const response = await app.request(
      "/mcp",
      post("tools/call", params, { ...mirrors, "mcp-param-issue": "=?base64?MDA3?=" }),
    );
    expect(await response.json()).toMatchObject({
      id: 0,
      result: {
        resultType: "complete",
        structuredContent: 7,
        content: [{ type: "text", text: "7" }],
      },
    });
    expect(log).toEqual(["input", "before 7", "lookup /mcp", "after", "output"]);
    log.length = 0;
    const event = new H3Event(toRequest("/other", { method: "POST", body: "unrelated" }));
    const native = await mcp.callTool("lookup", { id: "007" }, { event });
    expect(event.req.bodyUsed).toBe(false);
    if (native.resultType !== "complete") throw new Error("Expected a completed lookup");
    expect(native.structuredContent).toBe(7);
    expectTypeOf(native.structuredContent).toEqualTypeOf<number | undefined>();
    expect(log).toEqual(["input", "before 7", "lookup /other", "after", "output"]);
    const unknown: string = "unknown";
    await expect(mcp.callTool(unknown, {})).rejects.toMatchObject({ code: -32602 });
    // @ts-expect-error literal names must exist
    await expect(mcp.callTool("bad", {})).rejects.toMatchObject({ code: -32602 });
    // @ts-expect-error callers supply the input, not the transformed number
    expect(await mcp.callTool("lookup", 7)).toMatchObject({ isError: true });
  });

  it("uses explicit documents for discovery and raw headers, but the original validators for calls", async () => {
    const parse = vi.fn<(id: string) => number>(Number);
    const input: JSONSchemaDocument = {
      type: "object",
      properties: { id: { "type": "string", "x-mcp-header": "issue" } },
      required: ["id"],
    };
    const lookup = defineTool({
      validate: {
        input: {
          schema: mini.object({ id: mini.pipe(mini.string(), mini.transform(parse)) }),
          jsonSchema: input,
        },
        output: {
          schema: z.enum(["yes", "no"]).transform((value) => value === "yes"),
          jsonSchema: { type: "boolean" },
        },
      },
      middleware: [
        ({ arguments: args }, _event, next) => {
          expectTypeOf(args.id).toEqualTypeOf<number>();
          return next();
        },
      ],
      handler: ({ arguments: args }) => (args.id === 7 ? "yes" : "no"),
    });
    const server = defineMCP().tool("lookup", lookup).freeze();
    const list = await server.request("/", post("tools/list"));
    expect(await list.json()).toMatchObject({
      result: {
        tools: [{ name: "lookup", inputSchema: input, outputSchema: { type: "boolean" } }],
      },
    });
    const mismatch = await server.request(
      "/",
      post("tools/call", params, { ...mirrors, "mcp-param-issue": "7" }),
    );
    expect(mismatch.status).toBe(400);
    expect(parse).not.toHaveBeenCalled();
    const result = await server.request("/", post("tools/call", params, mirrors));
    expect(await result.json()).toMatchObject({ result: { structuredContent: true } });
    expect(parse).toHaveBeenCalledOnce();

    const native = await server.callTool("lookup", { id: "008" });
    if (native.resultType !== "complete") throw new Error("Expected a completed lookup");
    expectTypeOf(native.structuredContent).toEqualTypeOf<boolean | undefined>();
    expect(native.structuredContent).toBe(false);
    // @ts-expect-error Native calls supply the string, not the transformed number.
    expect(await server.callTool("lookup", { id: 7 })).toMatchObject({ isError: true });
    // @ts-expect-error The handler must return the validator's input, not its boolean output.
    defineTool({ validate: lookup.validate, handler: () => true });
  });

  it("validates and transforms output without publishing a schema when no converter exists", async () => {
    const output = mini.pipe(mini.string().check(mini.regex(/^\d+$/)), mini.transform(Number));
    const lookup = defineTool({
      validate: { input: z.object({ id: z.string() }), output },
      handler: ({ arguments: args }) => args.id,
    });
    const server = defineMCP({ tools: { lookup } });
    const list = await server.request("/", post("tools/list"));
    const body = await list.json();
    expect(body).toMatchObject({ result: { tools: [{ inputSchema: { type: "object" } }] } });
    expect(body).not.toHaveProperty("result.tools.0.outputSchema");
    const result = await server.request("/", post("tools/call", params, { "mcp-name": "lookup" }));
    expect(await result.json()).toMatchObject({ result: { structuredContent: 7 } });
    const native = await server.callTool("lookup", { id: "007" });
    if (native.resultType !== "complete") throw new Error("Expected a completed lookup");
    expectTypeOf(native.structuredContent).toEqualTypeOf<number | undefined>();
    expect(native.structuredContent).toBe(7);
    await expect(server.callTool("lookup", { id: "bad" })).rejects.toThrow(
      "Invalid output from tool lookup",
    );
    // @ts-expect-error The validation-only output still constrains the handler.
    defineTool({ validate: { output }, handler: () => 7 });
  });

  it("rejects unsafe numeric request IDs before dispatch and preserves string IDs", async () => {
    const handler = vi.fn<() => string>(() => "done");
    const server = defineMCP().tool("lookup", defineTool({ handler }));
    const request = post("tools/call", { name: "lookup" }, { "mcp-name": "lookup" }, "placeholder");
    // Inject raw tokens so the test client doesn't round them before the server sees them.
    const call = (raw: string) =>
      server.request("/", {
        ...request,
        body: request.body.replace('"placeholder"', raw),
      });

    for (const raw of [
      "9007199254740992",
      "9007199254740993",
      "-9007199254740992",
      "-9007199254740993",
    ]) {
      const reply = await (await call(raw)).json();
      expect(reply).toMatchObject({ error: { code: -32600 } });
      expect(reply).not.toHaveProperty("id");
    }
    expect(handler).not.toHaveBeenCalled();

    for (const id of [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, "9007199254740993"]) {
      const reply = await (await call(JSON.stringify(id))).json();
      expect(reply).toMatchObject({ id, result: { resultType: "complete" } });
    }
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it("uses metadata, version and method errors without calling an application", async () => {
    const handler = vi.fn<() => string>(() => "hello");
    const mcp = defineMCP({ tools: { lookup: defineTool({ handler }) } });
    const old = "2025-11-25";
    for (const [request, status, code] of [
      [post("tools/list", { _meta: {} }), 400, -32602],
      [
        post(
          "tools/list",
          { _meta: { ...metadata, [prefix + "protocolVersion"]: old } },
          { "mcp-protocol-version": old },
        ),
        400,
        -32022,
      ],
      [post("missing"), 404, -32601],
      [post("tools/call", { name: "missing" }, { "mcp-name": "missing" }), 200, -32602],
      [post("tools/call", params, mirrors, null), 200, -32600],
      [post("tools/call", params, mirrors, 1.5), 200, -32600],
    ] as const) {
      const res = await mcp.request("/", request);
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ error: { code } });
    }
    const notification = post("tools/call", params, mirrors);
    notification.body = JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
      params: { _meta: metadata, name: "lookup" },
    });
    expect((await mcp.request("/", notification)).status).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps actionable tool failures separate from faults and private exceptions", async () => {
    const error = new MCPToolError("Try another issue", { cause: Error("private") });
    const handler = vi.fn<() => void>();
    const mcp = defineMCP({
      tools: {
        input: defineTool({ validate: { input: z.object({ n: z.number() }) }, handler }),
        returned: defineTool({ validate: { output: z.number() }, handler: () => error }),
        thrown: defineTool({
          handler() {
            throw error;
          },
        }),
        fail: defineTool({
          handler() {
            throw Error("private");
          },
        }),
        invalid: defineTool({ validate: { output: z.number().min(5) }, handler: () => 0 }),
      },
    });
    for (const name of ["returned", "thrown"] as const) {
      expect(await mcp.callTool(name, {})).toMatchObject({
        resultType: "complete",
        isError: true,
        content: [{ type: "text", text: error.message }],
      });
    }
    const bad = await mcp.request(
      "/",
      post("tools/call", { name: "input" }, { "mcp-name": "input" }),
    );
    expect(await bad.json()).toMatchObject({ result: { isError: true } });
    expect(handler).not.toHaveBeenCalled();
    for (const name of ["fail", "invalid"]) {
      const r = await mcp.request("/", post("tools/call", { name }, { "mcp-name": name }));
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({
        jsonrpc: "2.0",
        id: 0,
        error: { code: -32603, message: "Internal error" },
      });
    }
  });

  it("exposes the server type without exporting a constructor", async () => {
    const api = await import("../../src/core/index.ts");
    expect(api).not.toHaveProperty("MCP");
    expectTypeOf(api).not.toHaveProperty("MCP");
    expectTypeOf(defineMCP()).toEqualTypeOf<MCP>();
  });

  it("snapshots children, applies prefixes and filters parent first before pagination", async () => {
    const order: string[] = [];
    const lookup = defineTool({ handler: ({ name }) => name });
    const child = defineMCP({
      base: "github",
      listTools(tools) {
        order.push("child");
        return tools;
      },
    }).tool("lookup", lookup);
    const root = defineMCP({
      base: "platform",
      pageSize: 1,
      listTools(tools) {
        order.push("parent");
        return tools;
      },
    })
      .mount("support", child)
      .tool("local", lookup);
    child.tool("later", lookup);
    const name = "platform.support.github.lookup";
    expect(await root.callTool(name, {})).toMatchObject({
      content: [{ type: "text", text: name }],
    });
    // @ts-expect-error a later registration does not change the snapshot
    await expect(root.callTool("platform.support.github.later", {})).rejects.toMatchObject({
      code: -32602,
    });
    const page = (await (await root.request("/", post("tools/list"))).json()) as {
      result: { nextCursor: string };
    };
    expect(page).toMatchObject({ result: { tools: [{ name }] } });
    expect(order).toEqual(["parent", "child"]);
    const next = await root.request("/", post("tools/list", { cursor: page.result.nextCursor }));
    expect(await next.json()).toMatchObject({ result: { tools: [{ name: "platform.local" }] } });
    expect(root.freeze()).toBe(root);
    expect(() => root.tool("late", lookup)).toThrow(/frozen/i);
  });

  it("checks prompt blocks and completion context and results before sending them", async () => {
    const complete = vi.fn<() => { values: string[]; total: number }>(() => ({
      values: ["42"],
      total: NaN,
    }));
    const server = defineMCP().prompt(
      "issue",
      definePrompt({
        arguments: { id: {} },
        complete,
        // @ts-expect-error Invalid content must also fail at runtime for JavaScript callers.
        middleware: [() => [{ role: "user", content: {} }]],
        handler: () => [],
      }),
    );
    const suggest = (args: object) =>
      server.request(
        "/",
        post("completion/complete", {
          ref: { type: "ref/prompt", name: "issue" },
          argument: { name: "id", value: "4" },
          context: { arguments: args },
        }),
      );

    const prompt = await server.request(
      "/",
      post("prompts/get", { name: "issue" }, { "mcp-name": "issue" }),
    );
    expect(await prompt.json()).toMatchObject({ error: { code: -32603 } });
    expect(await (await suggest({ missing: "x" })).json()).toMatchObject({
      error: { code: -32602 },
    });
    expect(complete).not.toHaveBeenCalled();
    expect(await (await suggest({})).json()).toMatchObject({ error: { code: -32603 } });
  });

  it("uses the same prompt and completion definitions for HTTP and native calls", async () => {
    const prompt = definePrompt({
      arguments: { issue: { required: true } },
      complete: ({ argument }) => ({ values: [argument.value + "2"] }),
      handler: (call) => [{ role: "user", content: { type: "text", text: call.arguments.issue } }],
    });
    const mcp = defineMCP().prompt("issue", prompt);
    expect(await mcp.getPrompt("issue", { issue: "42" })).toMatchObject({
      messages: [{ content: { text: "42" } }],
    });
    // @ts-expect-error required prompt argument
    await expect(mcp.getPrompt("issue", {})).rejects.toMatchObject({ code: -32602 });
    const r = await mcp.request(
      "/",
      post("completion/complete", {
        ref: { type: "ref/prompt", name: "issue" },
        argument: { name: "issue", value: "4" },
      }),
    );
    expect(await r.json()).toMatchObject({ result: { completion: { values: ["42"] } } });
  });
});

describe("defineMCPHandler", () => {
  it("uses h3 sessions to filter listings through both the mounted route and fetch", async () => {
    const session = { password: "s".repeat(32) };
    const handler = defineMCPHandler({
      tools: {
        lookup: defineTool({
          async handler(_call, event) {
            await (await useSession(event, session)).update({ show: true });
            return "ok";
          },
        }),
      },
      async listTools(tools, event) {
        return (await useSession(event, session)).data.show ? tools : [];
      },
    });
    expectTypeOf(handler).toEqualTypeOf<MCP["endpoint"]>();
    const app = new H3().all("/mcp", handler);
    const first = await app.request("/mcp", post("tools/list"));
    expect(await first.json()).toMatchObject({ result: { tools: [] } });
    const call = await app.request(
      "/mcp",
      post("tools/call", { name: "lookup" }, { "mcp-name": "lookup" }),
    );
    const cookie = call.headers.get("set-cookie")!.split(";")[0]!;
    const next = await handler.fetch(toRequest("/mcp", post("tools/list", {}, { cookie })));
    expect(await next.json()).toMatchObject({ result: { tools: [{ name: "lookup" }] } });
  });
});

describe("defineMCPPlugin", () => {
  it("applies plugin middleware to the host but isolates mounted middleware", async () => {
    const trace: string[] = [];
    const hostPlugin = defineMCPPlugin((mcp, label: string) =>
      mcp.use(async (call, event, next) => {
        trace.push(`${label}:${call.name}:${event.url.pathname}`);
        await next();
        trace.push("after");
      }),
    );
    const tool = defineTool({
      handler() {
        trace.push("handler");
        return 42;
      },
    });
    const child = defineMCP().tool("run", tool).register(hostPlugin("child"));
    const mcp = defineMCP().tool("run", tool).mount("nested", child).register(hostPlugin("host"));
    child.use(() => {
      throw new Error("not part of the mount");
    });
    await mcp.callTool("run", {});
    await mcp.request(
      "/api",
      post("tools/call", { name: "nested.run" }, { "mcp-name": "nested.run" }),
    );
    expect(trace).toEqual([
      "host:run:/",
      "handler",
      "after",
      "host:nested.run:/api",
      "child:nested.run:/api",
      "handler",
      "after",
      "after",
    ]);
    expect(() => mcp.use(() => {})).toThrow(/frozen/);
  });

  it("keeps the first tool's input and output types on duplicates", async () => {
    const tool = defineTool({
      validate: { input: z.object({ id: z.string() }), output: z.number() },
      handler: () => 42,
    });
    const mcp = defineMCP()
      .tool("run", tool)
      .tool(
        "run",
        defineTool({
          validate: { input: z.object({ other: z.number() }), output: z.string() },
          handler: () => "other",
        }),
      );
    const result = await mcp.callTool("run", { id: "1" });
    if (result.resultType !== "complete") throw new Error("Expected a complete result");
    expectTypeOf(result.structuredContent).toEqualTypeOf<number | undefined>();
    expect(result.structuredContent).toBe(42);
    // @ts-expect-error the duplicate never replaced the first tool's input schema
    expect(await mcp.callTool("run", { other: 1 })).toMatchObject({ isError: true });
  });

  it("extends the host with typed tools", async () => {
    const plugin = defineMCPPlugin((mcp, options: { text: string }) =>
      mcp.tool("hello", defineTool({ handler: () => options.text })),
    );
    const mcp = defineMCP().register(plugin({ text: "hello" }));
    expect(await mcp.callTool("hello", {})).toMatchObject({
      content: [{ type: "text", text: "hello" }],
    });
  });
});

describe("toolResult", () => {
  it("distinguishes explicit content from plain data and preserves falsy structured results", async () => {
    const mcp = defineMCP({
      tools: {
        data: defineTool({ handler: () => ({ content: "data", isError: true }) }),
        custom: defineTool({
          validate: { output: z.stringbool() },
          handler: () =>
            toolResult({ structuredContent: "false", content: [{ type: "text", text: "no" }] }),
        }),
        empty: defineTool({ handler: () => null }),
      },
    });
    expect(await mcp.callTool("data", {})).toMatchObject({
      structuredContent: { content: "data", isError: true },
    });
    expect(await mcp.callTool("custom", {})).toMatchObject({
      structuredContent: false,
      content: [{ type: "text", text: "no" }],
    });
    expect(await mcp.callTool("empty", {})).toMatchObject({
      structuredContent: null,
      content: [{ type: "text", text: "null" }],
    });
  });
});
