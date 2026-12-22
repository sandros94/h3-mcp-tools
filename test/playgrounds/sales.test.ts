import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { build, createNitro, prepare } from "nitro/builder";
import { join, resolve } from "pathe";
import { describe, expect, it, vi } from "vitest";

const rootDir = resolve(import.meta.dirname, "../../playgrounds/nitro-sales");
const version = "2026-07-28";

// A production process runs Nitro's scheduler and owns its SQLite connection.
async function start(cwd: string) {
  const child = spawn(process.execPath, [".output/server/index.mjs"], {
    cwd,
    env: { NITRO_HOST: "127.0.0.1", NITRO_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });

  const stop = async () => {
    child.kill();
    await closed;
  };

  try {
    const origin = await vi.waitFor(
      () => {
        const address = output.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
        if (!address) throw new Error(`Waiting for Nitro: ${output}`);
        return address;
      },
      { timeout: 5000 },
    );

    return {
      [Symbol.asyncDispose]: stop,
      async request(method: string, name: string, params: object) {
        const response = await fetch(new URL("mcp", origin), {
          method: "POST",
          headers: {
            "accept": "application/json, text/event-stream",
            "content-type": "application/json",
            "mcp-protocol-version": version,
            "mcp-method": method,
            "mcp-name": name,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params: {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": version,
                "io.modelcontextprotocol/clientCapabilities": {
                  extensions: { "io.modelcontextprotocol/tasks": {} },
                  elicitation: { form: {} },
                },
              },
            },
          }),
        });
        return response.json();
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

describe("Nitro sales reports", () => {
  it(
    "keeps choices and cancellations across a restart and accepts just one answer",
    { timeout: 30000 },
    async ({ onTestFinished }) => {
      const cwd = await mkdtemp(join(tmpdir(), "nitro-sales-"));
      onTestFinished(() => rm(cwd, { recursive: true, force: true }));
      await cp(join(rootDir, "data"), join(cwd, "data"), { recursive: true });
      const nitro = await createNitro({
        rootDir,
        buildDir: join(cwd, ".nitro"),
        output: { dir: join(cwd, ".output") },
        logLevel: 1,
      });
      onTestFinished(() => nitro.close());
      await prepare(nitro);
      await build(nitro);

      let taskId: string;
      let cancelled: string;
      {
        await using server = await start(cwd);
        const name = "sales.bestMonth";
        const create = () =>
          server.request("tools/call", name, { name, arguments: { year: 2026 } });
        const { result } = await create();
        expect(result).toMatchObject({ resultType: "task", status: "working" });
        taskId = result.taskId;
        cancelled = (await create()).result.taskId;
        await server.request("tasks/cancel", cancelled, { taskId: cancelled });

        await vi.waitFor(
          async () => {
            expect(await server.request("tasks/get", taskId, { taskId })).toMatchObject({
              result: {
                status: "input_required",
                inputRequests: { sales: { method: "elicitation/create" } },
              },
            });
          },
          { timeout: 12000, interval: 250 },
        );
      }

      // Resuming must use the original totals, not a second read of a changing ledger.
      await rm(join(cwd, "data/orders.ndjson"));
      await using server = await start(cwd);
      const answer = (currency: string) =>
        server.request("tasks/update", taskId, {
          taskId,
          inputResponses: { sales: { action: "accept", content: { currency } } },
        });
      expect(await answer("JPY")).toMatchObject({ error: { code: -32602 } });
      expect(await answer("EUR")).toMatchObject({ result: { resultType: "complete" } });
      await answer("USD");
      await server.request("tasks/cancel", taskId, { taskId });
      expect(await server.request("tasks/get", taskId, { taskId })).toMatchObject({
        result: {
          status: "completed",
          result: {
            structuredContent: { month: "2026-02", currency: "EUR", totalCents: 12700, orders: 2 },
          },
        },
      });
      expect(await server.request("tasks/get", cancelled, { taskId: cancelled })).toMatchObject({
        result: { status: "cancelled" },
      });
    },
  );
});
