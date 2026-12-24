import { extensionResult, withProgress } from "h3-mcp-tools";
import type { MCPExtensionResult, MCPToolWork } from "h3-mcp-tools";
import { resolve } from "pathe";
import { rolldown } from "rolldown";
import { describe, expect, expectTypeOf, it } from "vitest";

// Resolve the package's own exports just as a downstream ESM consumer would.
describe("extension exports", () => {
  it("preserves deferred result types in the published declarations", () => {
    const work = withProgress(() => 42);
    const job = extensionResult("com.example/jobs", () => ({ resultType: "job" }));
    expectTypeOf(work).not.toExtend<MCPToolWork<string>>();
    expectTypeOf(job).not.toExtend<MCPExtensionResult<{ resultType: "task" }>>();
  });

  it.each(["core", "skills", "tasks"])(
    "keeps only the selected factories in a %s bundle",
    async (entry) => {
      const input = resolve(import.meta.dirname, "consumer.mjs");
      const build = await rolldown({
        input,
        platform: "neutral",
        external: [/^h3$/, /^h3-route-tools\//, /^fast-uri$/],
        plugins: [
          {
            name: "consumer",
            resolveId(id) {
              if (id === input) return input;
            },
            load(id) {
              if (id !== input) return;
              const core = 'export { defineMCP } from "h3-mcp-tools";';
              return entry === "core"
                ? core
                : `${core} export { ${entry} } from "h3-mcp-tools/exts";`;
            },
          },
        ],
      });
      try {
        const { output } = await build.generate({ format: "esm", minify: true });
        const code = output.map((chunk) => (chunk.type === "chunk" ? chunk.code : "")).join("");
        expect(code).toContain("server/discover");
        expect(code.includes("skills/list")).toBe(entry === "skills");
        expect(code.includes("tasks/get")).toBe(entry === "tasks");
      } finally {
        await build.close();
      }
    },
  );
});
