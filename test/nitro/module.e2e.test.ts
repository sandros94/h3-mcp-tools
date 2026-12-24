import { randomUUID } from "node:crypto";
import { cp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { toRequest } from "h3";
import mcp, { defineMCPConfig } from "h3-mcp-tools/nitro";
import { build, createDevServer, createNitro, prepare, startPreview } from "nitro/builder";
import { join } from "pathe";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

const rootDir = fileURLToPath(new URL("./fixtures/app/", import.meta.url));
const version = "2026-07-28";
const prefix = "io.modelcontextprotocol/";

function post(
  method: string,
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return new Request("http://localhost/rpc", {
    method: "POST",
    headers: {
      "accept": "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-method": method,
      "mcp-protocol-version": version,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 0,
      method,
      params: {
        ...params,
        _meta: {
          [prefix + "protocolVersion"]: version,
          [prefix + "clientCapabilities"]: {},
          progressToken: 0,
        },
      },
    }),
  });
}

describe("h3-mcp-tools/nitro", () => {
  it("infers inline tool and prompt calls in runtime configuration", () => {
    const validate = { input: z.object({ id: z.number() }) };
    const config = defineMCPConfig({
      tools: { lookup: { validate, handler: (call) => call.arguments.id.toFixed() } },
      prompts: {
        summary: {
          arguments: { id: { required: true } },
          handler(call) {
            expectTypeOf(call.arguments.id).toBeString();
            return [];
          },
        },
      },
    });
    expect(config.tools?.lookup?.validate).toBe(validate);
    const handler = (_call: { arguments: { id: string } }) => "";
    // @ts-expect-error A runtime config must check the same input contract as defineMCP().
    defineMCPConfig({ tools: { lookup: { validate, handler } } });
  });

  it.for([".", "../other", "/absolute", "C:/"])(
    'rejects mcp.dir "%s" outside a server subdirectory',
    async (dir, { onTestFinished }) => {
      const nitro = await createNitro({ rootDir, mcp: { dir } });
      onTestFinished(() => nitro.close());

      expect(() => mcp.setup(nitro)).toThrow(/mcp\.dir/);
    },
  );

  it("rejects runtime options in build configuration instead of serializing them", async ({
    onTestFinished,
  }) => {
    const nitro = await createNitro({ rootDir });
    onTestFinished(() => nitro.close());

    // @ts-expect-error Plugins run in the server, not in the build.
    nitro.options.mcp = { plugins: [() => {}] };
    expect(() => mcp.setup(nitro)).toThrow(/mcp\/index\.ts.*mcp\.plugins/);
    // @ts-expect-error Origin predicates need the runtime configuration.
    nitro.options.mcp = { origin: { validate: () => true } };
    expect(() => mcp.setup(nitro)).toThrow(/origin.validate.*mcp\/index\.ts/);
    // @ts-expect-error A function would disappear when Nitro serializes the options.
    nitro.options.mcp = { origin: { allowMissing: () => false } };
    expect(() => mcp.setup(nitro)).toThrow(/origin.allowMissing/);
    // @ts-expect-error Only strings are valid hosts.
    nitro.options.mcp = { allowedHosts: [/localhost/] };
    expect(() => mcp.setup(nitro)).toThrow(/allowedHosts/);
  });

  it("uses inline options and a custom directory across server roots without an index", async ({
    onTestFinished,
  }) => {
    const dir = join(rootDir, "../../.tmp", randomUUID());
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const nitro = await createNitro({
      rootDir: dir,
      serverDir: join(rootDir, "server"),
      scanDirs: [join(rootDir, "layer/backend")],
      preset: "node-server",
      builder: "rolldown",
      logLevel: 1,
      modules: ["h3-mcp-tools/nitro"],
      mcp: {
        route: "/rpc",
        dir: "ai/context",
        base: "tracker",
        serverInfo: { name: "inline", version: "2" },
        allowedHosts: ["localhost"],
        origin: { allow: ["https://client.example"] },
      },
    });
    onTestFinished(() => nitro.close());
    await prepare(nitro);
    await build(nitro);
    const preview = await startPreview({ rootDir: dir, outputDir: nitro.options.output.dir });
    onTestFinished(() => preview.close());

    expect(
      (await preview.fetch(post("server/discover", {}, { origin: "http://localhost" }))).status,
    ).toBe(403);
    const discover = await preview.fetch(
      post("server/discover", {}, { origin: "https://client.example" }),
    );
    expect(await discover.json()).toMatchObject({
      result: { _meta: { [prefix + "serverInfo"]: { name: "inline" } } },
    });
    expect(await (await preview.fetch(post("tools/list"))).json()).toMatchObject({
      result: { tools: [{ name: "tracker.search" }] },
    });
    expect(await (await preview.fetch(post("prompts/list"))).json()).toMatchObject({
      result: { prompts: [{ name: "tracker.triage" }] },
    });
  });

  it("discovers added tools and drops deleted tools during development", async ({
    onTestFinished,
  }) => {
    const dir = join(rootDir, "../../.tmp", randomUUID());
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    await cp(join(rootDir, "server/mcp"), join(dir, "server/ai/assistant"), { recursive: true });
    const nitro = await createNitro({
      rootDir: dir,
      serverDir: "./server",
      dev: true,
      builder: "rolldown",
      logLevel: 1,
      modules: ["h3-mcp-tools/nitro"],
      mcp: { route: "/rpc", dir: "./ai/assistant/" },
      ignore: ["ai/assistant/tools/ignored.ts"],
    });
    onTestFinished(() => nitro.close());
    const server = createDevServer(nitro);
    onTestFinished(() => server.close());
    await prepare(nitro);
    await build(nitro);
    const check = (names: string[]) =>
      vi.waitFor(
        async () => {
          const response = await server.fetch(toRequest(post("tools/list", {}, { "x-list": "1" })));
          expect(await response.json()).toMatchObject({
            result: { tools: names.map((name) => ({ name })) },
          });
        },
        { timeout: 5000, interval: 100 },
      );
    await check(["issues.lookup"]);
    const extra = join(dir, "server/ai/assistant/tools/extra.ts");
    await writeFile(extra, "export default { handler: () => 1 };");
    await check(["extra", "issues.lookup"]);
    await rm(extra);
    await check(["issues.lookup"]);
  });

  it("serves discovered definitions through the core endpoint without changing ordinary routes", async () => {
    const workDir = join(rootDir, "../../.tmp", randomUUID());
    const nitro = await createNitro({
      rootDir,
      serverDir: "./server",
      preset: "node-server",
      builder: "rolldown",
      logLevel: 1,
      buildDir: join(workDir, ".nitro"),
      output: { dir: join(workDir, ".output") },
      modules: ["h3-mcp-tools/nitro"],
      mcp: {
        route: "/rpc",
        serverInfo: { name: "default", version: "0" },
        instructions: "Look up issues by ID.",
      },
      ignore: ["mcp/tools/ignored.ts"],
    });
    try {
      await prepare(nitro);
      await build(nitro);
      const preview = await startPreview({ rootDir, outputDir: nitro.options.output.dir });
      try {
        const send = async (request: Request) => preview.fetch(request);
        expect(await (await send(new Request("http://localhost/health"))).text()).toBe("ok");
        expect((await send(new Request("http://localhost/rpc"))).status).toBe(405);
        expect((await send(new Request("http://localhost/rpc/other"))).status).toBe(404);
        expect(await (await send(post("server/discover"))).json()).toMatchObject({
          result: {
            _meta: { [prefix + "serverInfo"]: { name: "tracker" } },
            instructions: "Look up issues by ID.",
            capabilities: {
              tools: {},
              prompts: {},
              resources: {},
              extensions: { [prefix + "skills"]: {} },
            },
          },
        });
        expect(await (await send(post("tools/list"))).json()).toMatchObject({
          result: { tools: [] },
        });
        expect(await (await send(post("tools/list", {}, { "x-list": "1" }))).json()).toMatchObject({
          result: {
            tools: [
              {
                name: "issues.lookup",
                inputSchema: { properties: { id: { "x-mcp-header": "issue" } } },
              },
            ],
          },
        });
        const lookup = (id: string) =>
          send(
            post(
              "tools/call",
              { name: "issues.lookup", arguments: { id: "007" } },
              { "mcp-name": "issues.lookup", "mcp-param-issue": id },
            ),
          );
        const mismatch = await lookup("7");
        expect(mismatch.status).toBe(400);
        expect(await mismatch.json()).toMatchObject({ error: { code: -32020 } });
        const response = await lookup("007");
        expect(response.headers.get("content-type")).toBe("text/event-stream");
        const body = await response.text();
        expect(body).toContain("notifications/progress");
        expect(body).toContain('"structuredContent":7');
        expect(
          await (
            await send(post("prompts/get", { name: "summary" }, { "mcp-name": "summary" }))
          ).json(),
        ).toMatchObject({ result: { messages: [{ content: { text: "/rpc" } }] } });
        expect(await (await send(post("resources/templates/list"))).json()).toMatchObject({
          result: {
            resourceTemplates: [
              { uriTemplate: "repo://tracker/files/{name}.json" },
              { uriTemplate: "repo://tracker/issues/{id}" },
              { uriTemplate: "repo://archive/issues?id={id}" },
              { uriTemplate: "repo://editor/drafts/:id?revision={rev}" },
            ],
          },
        });
        expect(await (await send(post("resources/list"))).json()).toMatchObject({
          result: {
            resources: [
              { uri: "skill://triage/SKILL.md" },
              { uri: "repo://tracker/status" },
              { uri: "repo://tracker/notes?view=latest" },
              { uri: "repo://tracker/guide" },
            ],
          },
        });
        for (const [uri, text] of [
          ["repo://tracker/status", "Online"],
          ["repo://tracker/notes?view=latest", "Latest"],
          ["repo://archive/issues?id=7", "7"],
          ["repo://editor/drafts/:id?revision=7", '{"rev":"7"}'],
          ["repo://tracker/files/q1.2026.json", "q1.2026"],
          ["repo://tracker/guide", "Welcome"],
          ["repo://tracker/issues/42", "42"],
        ] as const) {
          expect(
            await (await send(post("resources/read", { uri }, { "mcp-name": uri }))).json(),
          ).toMatchObject({ result: { contents: [{ uri, text }] } });
        }
        const uri = "repo://editor/drafts/42?revision=7";
        const missing = await send(post("resources/read", { uri }, { "mcp-name": uri }));
        expect(await missing.json()).toMatchObject({ error: { code: -32602, data: { uri } } });
      } finally {
        await preview.close();
      }
    } finally {
      await nitro.close();
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
