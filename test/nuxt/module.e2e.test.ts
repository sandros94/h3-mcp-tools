import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";

import { buildNuxt, getNuxtVersion, loadNuxt, writeTypes } from "@nuxt/kit";
import { startPreview } from "nitro/builder";
import { join } from "pathe";
import { describe, expect, it, onTestFinished } from "vitest";

const fixtures = join(import.meta.dirname, "fixtures");
const version = "2026-07-28";

function callTool(route: string, name: string) {
  return new Request(`http://localhost${route}`, {
    method: "POST",
    headers: {
      "accept": "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-method": "tools/call",
      "mcp-name": name,
      "mcp-protocol-version": version,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 0,
      method: "tools/call",
      params: {
        name,
        arguments: {},
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

function buildDirectory(rootDir: string) {
  const dir = join(rootDir, ".nuxt/test", randomUUID());
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function preview(fixture: string) {
  const rootDir = join(fixtures, fixture);
  const buildDir = buildDirectory(rootDir);
  const outputDir = join(buildDir, "output");
  const nuxt = await loadNuxt({
    cwd: rootDir,
    overrides: { buildDir, typesDir: buildDir, nitro: { output: { dir: outputDir } } },
  });
  try {
    await buildNuxt(nuxt);
  } finally {
    await nuxt.close();
  }
  const routes = await readFile(join(buildDir, "server-routes.d.ts"), "utf8");
  const imports = await readFile(join(buildDir, "imports.d.ts"), "utf8");
  const server = await startPreview({ rootDir, outputDir });
  onTestFinished(() => server.close());
  return { server, routes, imports, version: getNuxtVersion(nuxt) };
}

describe("h3-mcp-tools/nuxt", () => {
  it("serves the default directory on Nuxt 4 without the route-tools module", async () => {
    const { server, routes, imports, version } = await preview("defaults");
    expect(version).toMatch(/^4\./);
    expect(routes).not.toContain("#h3-mcp-tools/endpoint");
    expect(imports).not.toContain("h3-mcp-tools");
    const response = await server.fetch(callTool("/mcp", "status"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      result: { structuredContent: { path: "/mcp" } },
    });
  });

  it("discovers a layer tool alongside route-tools on Nuxt 5", async () => {
    const { server, routes, imports, version } = await preview("app");
    expect(version).toMatch(/^5\./);
    expect(routes).not.toContain("#h3-mcp-tools/endpoint");
    expect(routes).toContain('"/status"');
    expect(imports).not.toContain("h3-mcp-tools");
    const response = await server.fetch(callTool("/rpc", "tracker.status"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      result: { structuredContent: { path: "/rpc" } },
    });
    const status = await server.fetch(new Request("http://localhost/api/status"));
    expect(await status.json()).toEqual({ status: "online" });
    const document = await server.fetch(new Request("http://localhost/_openapi.json"));
    expect(Object.keys((await document.json()).paths)).toEqual(["/api/status"]);
  });

  it.for([{ mcp: { autoImports: false } }, { nitro: { imports: false as const } }])(
    "respects disabled server imports: %j",
    async (options) => {
      const cwd = join(fixtures, "defaults");
      const buildDir = buildDirectory(cwd);
      const overrides = { buildDir, typesDir: buildDir, ...options };
      const nuxt = await loadNuxt({ cwd, overrides });
      onTestFinished(() => nuxt.close());
      await writeTypes(nuxt);
      const imports = await readFile(join(buildDir, "types/server-imports.d.ts"), "utf8");
      expect(imports).not.toContain("h3-mcp-tools");
      expect(nuxt.options.nitro.modules).toContainEqual(
        expect.objectContaining({ name: "h3-mcp-tools" }),
      );
    },
  );
});
