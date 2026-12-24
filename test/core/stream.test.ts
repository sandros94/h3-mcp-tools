import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

import {
  defineMCP,
  defineTool,
  inputRequired,
  MCPRequestError,
  MCPToolError,
  type MCPToolWork,
  withProgress,
} from "../../src/core/index.ts";

const version = "2026-07-28";
const prefix = "io.modelcontextprotocol/";
const subscription = { [prefix + "subscriptionId"]: 0 };
function request(method: string, params: Record<string, unknown>, token?: string | number) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "accept": "application/json, text/event-stream",
    "mcp-method": method,
    "mcp-protocol-version": version,
  };
  if (method === "tools/call") headers["mcp-name"] = "work";
  return new Request("https://example.test/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      method,
      id: 0,
      params: {
        ...params,
        _meta: {
          [prefix + "protocolVersion"]: version,
          [prefix + "clientCapabilities"]: {},
          progressToken: token,
        },
      },
    }),
  });
}
async function frames(response: Response) {
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  return (await response.text())
    .trim()
    .split("\n\n")
    .map((line) => JSON.parse(line.slice(6)) as unknown);
}

describe("defineMCP", () => {
  it("rejects unsafe progress tokens before dispatch and echoes string tokens exactly", async () => {
    const handler = vi.fn<() => MCPToolWork<Promise<boolean>>>(() =>
      withProgress(async (report) => {
        await report?.({ progress: 1 });
        return true;
      }),
    );
    const server = defineMCP().tool("work", defineTool({ handler }));
    const call = (token: string | number) =>
      server.fetch(request("tools/call", { name: "work" }, token));
    const unsafe = await call(Number.MAX_SAFE_INTEGER + 1);
    expect(await unsafe.json()).toMatchObject({ error: { code: -32602 } });
    expect(handler).not.toHaveBeenCalled();
    const token = "9007199254740993";
    expect((await frames(await call(token)))[0]).toMatchObject({
      params: { progressToken: token },
    });
  });

  it("acknowledges the supported subset first, filters changes and closes with the same ID", async () => {
    const mcp = defineMCP({
      tools: { work: defineTool({ handler: () => true }) },
      subscriptions: {
        toolsListChanged: true,
        async *listen(call, event) {
          expect(event.url.pathname).toBe("/mcp");
          expect(call.notifications).toEqual({ toolsListChanged: true });
          yield "promptsListChanged" as const;
          yield { uri: "repo://private/guide" };
          yield "toolsListChanged" as const;
        },
      },
    });
    const response = await mcp.fetch(
      request("subscriptions/listen", {
        notifications: { toolsListChanged: true, resourcesListChanged: true },
      }),
    );
    expect(await frames(response)).toEqual([
      {
        jsonrpc: "2.0",
        method: "notifications/subscriptions/acknowledged",
        params: { _meta: subscription, notifications: { toolsListChanged: true } },
      },
      {
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
        params: { _meta: subscription },
      },
      { jsonrpc: "2.0", id: 0, result: { resultType: "complete", _meta: subscription } },
    ]);
    const invalid = await mcp.fetch(request("subscriptions/listen", {}));
    expect(await invalid.json()).toMatchObject({ error: { code: -32602 } });
  });

  it("acknowledges after setup without waiting for the first change", async () => {
    const entered = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const change = Promise.withResolvers<void>();
    const server = defineMCP({
      tools: { work: defineTool({ handler: () => true }) },
      subscriptions: {
        toolsListChanged: true,
        async listen() {
          entered.resolve();
          await ready.promise;
          return (async function* () {
            await change.promise;
            yield "toolsListChanged" as const;
          })();
        },
      },
    });
    const response = server.fetch(
      request("subscriptions/listen", { notifications: { toolsListChanged: true } }),
    );
    await entered.promise;
    const state = await Promise.race([
      Promise.resolve(response).then(() => "acknowledged"),
      new Promise<string>((resolve) => setImmediate(resolve, "waiting")),
    ]);
    ready.resolve();
    const reader = (await response).body!.getReader();
    const first = await reader.read();
    change.resolve();
    expect(state).toBe("waiting");
    expect(new TextDecoder().decode(first.value)).toContain(
      "notifications/subscriptions/acknowledged",
    );
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      "notifications/tools/list_changed",
    );
    await reader.cancel();
  });

  it("returns setup failures before committing the subscription stream", async () => {
    const server = defineMCP({
      tools: { work: defineTool({ handler: () => true }) },
      subscriptions: {
        toolsListChanged: true,
        async listen() {
          throw new MCPRequestError(403, "Forbidden", { status: 403 });
        },
      },
    });
    const response = await server.fetch(
      request("subscriptions/listen", { notifications: { toolsListChanged: true } }),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: 403 } });
  });

  it.each(["input", "output"] as const)(
    "honors native cancellation during %s validation",
    async (direction) => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<boolean>();
      const controller = new AbortController();
      const schema = z.object({}).refine(() => {
        entered.resolve();
        return release.promise;
      });
      const work = defineTool({ validate: { [direction]: schema }, handler: () => ({}) });
      const server = defineMCP({ tools: { work } });

      const result = server.callTool("work", {}, { signal: controller.signal });
      await entered.promise;
      controller.abort();
      release.resolve(direction === "output");

      await expect(result).rejects.toBe(controller.signal.reason);
    },
  );

  it("keeps progress opt-in and cancels work on premature response closure", async () => {
    const pending = Promise.withResolvers<void>();
    const aborted = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const work = defineTool({
      handler({ signal }) {
        return withProgress(async (progress) => {
          if (!progress) return "quiet";
          signal.addEventListener("abort", () => aborted.resolve(), { once: true });
          await progress({ progress: 1 });
          pending.resolve();
          await aborted.promise;
          done.resolve();
          return "stopped";
        });
      },
    });
    const mcp = defineMCP({ tools: { work } });
    const quiet = await mcp.fetch(request("tools/call", { name: "work" }));
    expect(await quiet.json()).toMatchObject({ result: { content: [{ text: "quiet" }] } });
    const response = await mcp.fetch(request("tools/call", { name: "work" }, 0));
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"progressToken":0');
    await pending.promise;
    await reader.cancel();
    await done.promise;
    expect((await reader.read()).done).toBe(true);
  });
});

describe("withProgress", () => {
  it("runs only the final middleware selection and infers the completed data", async () => {
    const run = vi.fn<() => number>(() => 7);
    const work = defineTool({
      middleware: [
        async (call, _event, next) => {
          const selected = await next();
          if (!call.requestState) return inputRequired({ requestState: "ready" });
          return selected;
        },
      ],
      handler(call) {
        expect(call).not.toHaveProperty("progress");
        return withProgress(async (progress) => {
          await progress?.({ progress: 1 });
          return run();
        });
      },
    });
    const mcp = defineMCP({ tools: { work } });
    const first = await mcp.fetch(request("tools/call", { name: "work" }, 0));
    expect(await first.json()).toMatchObject({ result: { resultType: "input_required" } });
    expect(run).not.toHaveBeenCalled();
    const onProgress = vi.fn<() => void>();
    const result = await mcp.callTool("work", {}, { requestState: "ready", onProgress });
    if (result.resultType !== "complete") throw new Error("Expected completion");
    expectTypeOf(result.structuredContent).toEqualTypeOf<number | undefined>();
    expect(result.structuredContent).toBe(7);
    expect(onProgress).toHaveBeenCalledWith({ progress: 1 });
    expect(run).toHaveBeenCalledOnce();
  });

  it("rejects another round inside final work and preserves deliberate failures", async () => {
    const mcp = defineMCP({
      tools: {
        invalid: defineTool({
          // @ts-expect-error final work cannot request another input round
          handler: () => withProgress(async () => inputRequired({ requestState: "late" })),
        }),
        failed: defineTool({
          handler: () =>
            withProgress(() => {
              throw new MCPToolError("Try again");
            }),
        }),
      },
    });
    await expect(mcp.callTool("invalid", {})).rejects.toThrow(/before withProgress/);
    expect(await mcp.callTool("failed", {})).toMatchObject({
      isError: true,
      content: [{ text: "Try again" }],
    });
  });

  it("sends only declared progress fields and rejects non-finite totals before streaming", async () => {
    class Update {
      internal = "private";
      get progress() {
        return 1;
      }
      total = 2;
    }
    const update = new Update();
    const work = defineTool({ handler: () => withProgress(async (report) => report?.(update)) });
    const server = defineMCP({ tools: { work } });
    const run = () => server.fetch(request("tools/call", { name: "work" }, 0));

    const [frame] = await frames(await run());
    expect(frame).toEqual({
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progressToken: 0, progress: 1, total: 2 },
    });
    update.total = Infinity;
    expect(await (await run()).json()).toMatchObject({ error: { code: -32603 } });
  });

  it("rejects repeated progress values", async () => {
    const report = vi.fn<() => void>();
    const mcp = defineMCP({
      tools: {
        work: defineTool({
          handler: () =>
            withProgress(async (progress) => {
              await progress?.({ progress: 1 });
              await progress?.({ progress: 1 });
            }),
        }),
      },
    });
    await expect(mcp.callTool("work", {}, { onProgress: report })).rejects.toThrow(/increase/);
    expect(report).toHaveBeenCalledOnce();
  });
});
