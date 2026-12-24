import { createHash } from "node:crypto";

import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

import { skills, task, tasks } from "../../src/core/exts.ts";
import type { MCPTaskDetails, MCPTasksOptions } from "../../src/core/exts.ts";
import {
  defineMCP,
  defineTool,
  elicitForm,
  inputRequired,
  MCPToolError,
  text,
  toolFailure,
  toolResult,
  toolSuccess,
  withProgress,
} from "../../src/core/index.ts";

const version = "2026-07-28";
const taskId = "job-42";
const clientCapabilities = { extensions: { "io.modelcontextprotocol/tasks": {} } };
const seed = {
  taskId,
  status: "working",
  createdAt: "2026-12-01T10:00:00Z",
  lastUpdatedAt: "2026-12-01T10:00:00Z",
  ttlMs: 30000,
} as const;
function post(
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  capabilities: object = {},
) {
  const _meta = {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": capabilities,
    "progressToken": 0,
  };
  return {
    method: "POST",
    headers: {
      "mcp-method": method,
      "mcp-protocol-version": version,
      "content-type": "application/json",
      "accept": "application/json, text/event-stream",
      ...(name && { "mcp-name": name }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta } }),
  };
}

describe("extension factories", () => {
  it("exposes single-file skills through discovery, listing, lookup and a verifiable resource", async () => {
    const name = "issue-triage";
    const description = 'Choose a queue: "bug" or "feature".';
    const body = "Review the issue and propose a label. 🐛";
    const uri = `skill://${name}/SKILL.md`;
    const server = defineMCP({ pageSize: 1 }).register(
      skills({
        [name]: { description, body },
        review: { description: "Check a patch", body: "Read the diff." },
      }),
    );
    const request = async (method: string, params?: Record<string, unknown>, mirror?: string) =>
      (await server.request("/", post(method, params, mirror))).json();
    expect(await request("server/discover")).toMatchObject({
      result: {
        capabilities: { resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } },
      },
    });
    const { result } = await request("skills/list");
    expect(result.skills).toHaveLength(1);
    expect(result.nextCursor).toBeTypeOf("string");
    expect(await request("skills/list", { cursor: result.nextCursor })).toMatchObject({
      result: { skills: [{ frontmatter: { name: "review" } }] },
    });
    expect(await request("skills/list", { cursor: "bad" })).toMatchObject({
      error: { code: -32602 },
    });
    const {
      result: {
        contents: [{ text }],
      },
    } = await request("resources/read", { uri }, uri);
    expect(text).toContain(body);
    expect(result.skills[0]).toEqual({
      uri,
      frontmatter: { name, description },
      resources: [
        {
          uri,
          digest: `sha256:${createHash("sha256").update(text).digest("hex")}`,
          size: Buffer.byteLength(text),
        },
      ],
    });
    expect(await request("skills/get", { uri })).toMatchObject({
      result: { skill: result.skills[0], ttlMs: 0, cacheScope: "private" },
    });
    expect(await request("skills/get", { uri: "skill://missing/SKILL.md" })).toMatchObject({
      error: { code: -32602 },
    });
    expect(() => defineMCP().register(skills({ "bad--name": { body, description } }))).toThrow(
      /skill/,
    );
  });

  it("checks the UTF-8 size of the whole skill, including frontmatter", () => {
    const description = "Guide";
    const header = '---\nname: "review"\ndescription: "Guide"\n---\n';
    const body = "a".repeat(16 * 1024 * 1024 - header.length - 1);
    const register = (last: string) =>
      defineMCP().register(skills({ review: { description, body: body + last } }));
    expect(() => register("a")).not.toThrow();
    expect(() => register("é")).toThrow(/16 MiB/);
  });

  it("refuses to publish a digest for a resource already owned by another handler", () => {
    const host = defineMCP().resource("skill://review/SKILL.md", {
      name: "other",
      handler: () => [],
    });
    expect(() =>
      host
        .register(skills({ review: { description: "Review a patch", body: "Read the diff." } }))
        .freeze(),
    ).toThrow(/skill:\/\/review/);
  });

  it("selects work only after validation, middleware and capability checks and returns a flat task", async () => {
    const create = vi.fn<() => typeof seed>(() => seed);
    const update = vi.fn<() => void>();
    const cancel = vi.fn<() => void>();
    const get = vi.fn<(call: { taskId: string }) => typeof seed | undefined>((call) =>
      call.taskId === taskId ? seed : undefined,
    );
    const build = defineTool({
      validate: { input: z.object({ ref: z.string() }), output: z.string() },
      handler: () => task(create),
    });
    const backend = tasks({ get, update, cancel });
    const server = defineMCP().register(backend).tool("build", build);
    const args = { name: "build", arguments: { ref: "main" } };
    const invoke = async (
      method: string,
      params: Record<string, unknown>,
      name: string,
      capabilities: object = clientCapabilities,
    ) => (await server.request("/", post(method, params, name, capabilities))).json();
    const missing = { error: { code: -32021, data: { requiredCapabilities: clientCapabilities } } };
    expect(await invoke("tools/call", args, "build", {})).toMatchObject(missing);
    expect(await invoke("tools/call", { name: "build", arguments: {} }, "build")).toMatchObject({
      result: { isError: true },
    });
    const replacement = defineTool({
      ...build,
      middleware: [
        async (_call, _event, next) => {
          await next();
          return "skip";
        },
      ],
    });
    const replaced = defineMCP().register(backend).tool("build", replacement);
    expect(await replaced.callTool("build", args.arguments, { clientCapabilities })).toMatchObject({
      resultType: "complete",
      structuredContent: "skip",
    });
    expect(create).not.toHaveBeenCalled();
    expect(await invoke("tools/call", args, "build")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: { resultType: "task", ...seed },
    });
    const native = await server.callTool("build", args.arguments, { clientCapabilities });
    if (native.resultType !== "task") throw new Error("Expected task");
    expectTypeOf(native.taskId).toEqualTypeOf<string>();
    const name: string = "build";
    const dynamic = await server.callTool(name, args.arguments, { clientCapabilities });
    expectTypeOf(dynamic.resultType).toEqualTypeOf<"task" | "complete" | "input_required">();
    expect(dynamic.resultType).toBe("task");
    expect(create).toHaveBeenCalledTimes(3);
    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) {
      expect(await invoke(method, { taskId }, taskId, {})).toMatchObject(missing);
      expect(await invoke(method, { taskId }, "wrong")).toMatchObject({ error: { code: -32020 } });
    }
    expect(get).not.toHaveBeenCalled();
    expect(await invoke("tasks/get", { taskId }, taskId)).toMatchObject({
      result: { resultType: "complete", ...seed },
    });
    expect(await invoke("tasks/get", { taskId: "missing" }, "missing")).toMatchObject({
      error: { code: -32602 },
    });
    expect(
      await invoke("tasks/update", { taskId, inputResponses: { ask: { action: "bad" } } }, taskId),
    ).toMatchObject({ error: { code: -32602 } });
    expect(update).not.toHaveBeenCalled();
    expect(
      await invoke(
        "tasks/update",
        { taskId, inputResponses: { ask: { action: "cancel" } } },
        taskId,
      ),
    ).toMatchObject({ result: { resultType: "complete" } });
    expect(update).toHaveBeenCalledOnce();
    expect(await invoke("tasks/cancel", { taskId }, taskId)).toMatchObject({
      result: { resultType: "complete" },
    });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("does not create or poll tasks for an unknown revision", async () => {
    const create = vi.fn<() => typeof seed>(() => seed);
    const get = vi.fn<() => typeof seed>(() => seed);
    const server = defineMCP()
      .register(tasks({ get, update: () => false, cancel: () => false }))
      .tool("build", defineTool({ handler: () => task(create) }));
    const capabilities = {
      extensions: { "io.modelcontextprotocol/tasks": { revision: "unknown" } },
    };
    const call = server.callTool("build", {}, { clientCapabilities: capabilities });
    await expect(call).rejects.toMatchObject({ code: -32021 });
    const response = await server.request("/", post("tasks/get", { taskId }, taskId, capabilities));
    expect(await response.json()).toMatchObject({ error: { code: -32021 } });
    expect(create).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it("checks outstanding elicitation modes on each poll without consuming the request", async () => {
    const inputRequests = {
      confirm: elicitForm({ message: "Deploy?", properties: { yes: { type: "boolean" } } }),
    };
    const server = defineMCP().register(
      tasks({
        get: () => ({ ...seed, status: "input_required", inputRequests }),
        update: () => false,
        cancel: () => false,
      }),
    );
    const poll = (elicitation?: object) =>
      server.request(
        "/",
        post("tasks/get", { taskId }, taskId, { ...clientCapabilities, elicitation }),
      );

    for (const modes of [undefined, { url: {} }]) {
      const denied = await poll(modes);
      expect(denied.status).toBe(400);
      expect(await denied.json()).toMatchObject({
        error: { code: -32021, data: { requiredCapabilities: { elicitation: { form: {} } } } },
      });
    }
    expect(await (await poll({})).json()).toMatchObject({ result: { inputRequests } });
  });

  it("rejects malformed task timestamps and unassigned task error codes", async () => {
    const get = vi.fn<MCPTasksOptions["get"]>();
    const server = defineMCP().register(tasks({ get, update: () => false, cancel: () => false }));
    const poll = async () =>
      (await server.request("/", post("tasks/get", { taskId }, taskId, clientCapabilities))).json();

    get.mockReturnValueOnce({ ...seed, createdAt: "2026-12-01T11:00:00+01:00" });
    expect(await poll()).toMatchObject({ result: { taskId } });
    for (const createdAt of ["December 1, 2026", "2026-02-29T12:00:00Z"]) {
      get.mockReturnValueOnce({ ...seed, createdAt });
      expect(await poll()).toMatchObject({ error: { code: -32603 } });
    }
    get.mockReturnValueOnce({ ...seed, status: "input_required", inputRequests: {} });
    expect(await poll()).toMatchObject({ error: { code: -32603 } });
    get.mockReturnValueOnce({
      ...seed,
      status: "failed",
      error: { code: -32023, message: "Unassigned" },
    });
    expect(await poll()).toMatchObject({ error: { code: -32603 } });
  });

  it("checks the schema of a saved form before returning a task", async () => {
    const title = elicitForm({
      message: "Title?",
      properties: { title: { type: "string", minLength: -1 } },
    });
    const server = defineMCP().register(
      tasks({
        get: () => ({ ...seed, status: "input_required", inputRequests: { title } }),
        update: () => false,
        cancel: () => false,
      }),
    );
    const response = await server.request(
      "/",
      post("tasks/get", { taskId }, taskId, { ...clientCapabilities, elicitation: {} }),
    );
    expect(await response.json()).toMatchObject({ error: { code: -32603 } });
  });

  it("accepts handler outcomes and saved results without exposing private causes", async () => {
    const get = vi.fn<MCPTasksOptions["get"]>();
    const server = defineMCP().register(tasks({ get, update: () => false, cancel: () => false }));
    const poll = async () => {
      const response = await server.request(
        "/",
        post("tasks/get", { taskId }, taskId, { ...clientCapabilities, elicitation: {} }),
      );
      return response.json();
    };
    const content = [text("Build 42")];
    const explicit = toolResult({ structuredContent: 42, content });
    const failure = new MCPToolError("Try again", { cause: new Error("private") });
    const saved: MCPTaskDetails<number> = {
      ...seed,
      status: "completed",
      result: toolSuccess(42, content),
    };
    expectTypeOf(saved.result.structuredContent).toEqualTypeOf<number | undefined>();
    for (const result of [explicit, structuredClone(saved.result)]) {
      get.mockReturnValueOnce({ ...seed, status: "completed", result });
      expect((await poll()).result).toEqual({ resultType: "complete", ...saved });
    }
    for (const result of [failure, toolFailure(failure.message)]) {
      get.mockReturnValueOnce({ ...seed, status: "completed", result });
      expect((await poll()).result).toEqual({
        resultType: "complete",
        ...seed,
        status: "completed",
        result: {
          resultType: "complete",
          isError: true,
          content: [{ type: "text", text: "Try again" }],
        },
      });
    }
    get.mockReturnValueOnce({ ...seed, status: "completed", result: toolResult({ content }) });
    expect((await poll()).result.result).toEqual({ resultType: "complete", content });
    const inputRequests = {
      confirm: elicitForm({ message: "Deploy?", properties: { yes: { type: "boolean" } } }),
    };
    get.mockReturnValueOnce({ ...seed, status: "input_required", inputRequests });
    expect((await poll()).result).toEqual({
      resultType: "complete",
      ...seed,
      status: "input_required",
      inputRequests,
    });
    expectTypeOf({ ...saved, result: inputRequired({ inputRequests }) }).not.toExtend<
      Awaited<ReturnType<MCPTasksOptions["get"]>>
    >();
    expectTypeOf({ ...saved, result: explicit }).not.toExtend<MCPTaskDetails>();
    expectTypeOf({ ...saved, result: toolSuccess("42") }).not.toExtend<MCPTaskDetails<number>>();
  });

  it("projects only the current task state", async () => {
    const get = vi.fn<MCPTasksOptions["get"]>();
    const server = defineMCP().register(tasks({ get, update: () => false, cancel: () => false }));
    const poll = async () =>
      (
        await server.request(
          "/",
          post("tasks/get", { taskId }, taskId, { ...clientCapabilities, elicitation: {} }),
        )
      ).json();
    const result = {
      resultType: "complete",
      isError: true,
      content: [{ type: "text", text: "Build failed" }],
    } as const;
    const details = { ...seed, status: "completed", result, privateQueue: "internal" } as const;
    get.mockResolvedValueOnce(details);
    expect((await poll()).result).toEqual({
      resultType: "complete",
      ...seed,
      status: "completed",
      result,
    });
    const error = { code: -32603, message: "Backend error" };
    get.mockResolvedValueOnce({ ...seed, status: "failed", error });
    expect((await poll()).result).toEqual({
      resultType: "complete",
      ...seed,
      status: "failed",
      error,
    });
    const inputRequests = {
      approve: {
        method: "elicitation/create",
        params: {
          message: "Deploy?",
          requestedSchema: { type: "object", properties: { yes: { type: "boolean" } } },
        },
      },
    } as const;
    get.mockResolvedValueOnce({ ...seed, status: "input_required", inputRequests });
    expect((await poll()).result).toEqual({
      resultType: "complete",
      ...seed,
      status: "input_required",
      inputRequests,
    });
    get.mockResolvedValueOnce({ ...seed, status: "cancelled" });
    expect((await poll()).result.status).toBe("cancelled");
    get.mockResolvedValueOnce({ ...seed, taskId: "another" });
    expect(await poll()).toMatchObject({ error: { code: -32603 } });
  });

  it("rejects undeclared task subscriptions before acknowledging the stream", async () => {
    const server = defineMCP({
      subscriptions: {
        async *listen() {
          yield "toolsListChanged" as const;
        },
      },
    }).register(tasks({ get: () => undefined, update: () => false, cancel: () => false }));
    const denied = await server.request(
      "/",
      post("subscriptions/listen", { notifications: { taskIds: [taskId] } }),
    );
    expect(denied.status).toBe(400);
    expect(await denied.json()).toMatchObject({ error: { code: -32021 } });
  });

  it("keeps ordinary task-shaped data ordinary and forbids unregistered and nested work", async () => {
    const create = vi.fn<() => typeof seed>(() => seed);
    const server = defineMCP({
      tools: {
        plain: defineTool({ handler: () => ({ resultType: "task", ...seed }) }),
        unregistered: defineTool({ handler: () => task(create) }),
        nested: defineTool({
          // @ts-expect-error deferred final work cannot return a protocol outcome
          handler: () => withProgress(() => task(create)),
        }),
      },
    });
    expect(await server.callTool("plain", {})).toMatchObject({
      resultType: "complete",
      structuredContent: { resultType: "task" },
    });
    await expect(server.callTool("unregistered", {}, { clientCapabilities })).rejects.toThrow(
      /not registered/,
    );
    await expect(server.callTool("nested", {}, { clientCapabilities })).rejects.toThrow(
      /withProgress/,
    );
    expect(create).not.toHaveBeenCalled();
  });
});
