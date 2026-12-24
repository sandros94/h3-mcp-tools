import { describe, expect, expectTypeOf, it, vi } from "vitest";

import {
  defineMCP,
  defineTool,
  inputRequired,
  MCPToolError,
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
    const handler = vi.fn(() =>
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
