import { addServerImports, defineNuxtModule, getNitroVersion } from "@nuxt/kit";
import type {} from "@nuxt/nitro-v3-server/augments";

import mcp from "../nitro/index.ts";
import { ENDPOINT_ID } from "../nitro/options.ts";
import type { MCPNitroOptions } from "../nitro/options.ts";

const AUTO_IMPORTS = [
  "defineMCPConfig",
  "defineMCPPlugin",
  "defineTool",
  "definePrompt",
  "defineResource",
  "defineResourceTemplate",
  "toolResult",
  "toolSuccess",
  "toolFailure",
  "promptMessage",
  "withProgress",
  "inputRequired",
] as const;
/** A server helper selectable in `mcp.autoImports`. Import extensions explicitly. */
export type AutoImportName = (typeof AUTO_IMPORTS)[number];

/** Static defaults for the MCP server shared by the app and its Nuxt layers. */
export interface ModuleOptions extends MCPNitroOptions {
  /** Auto-import all supported server helpers by default, a list of names, or none with `false`. */
  readonly autoImports?: boolean | readonly AutoImportName[];
}

/**
 * Discover MCP definitions under each layer's `server/mcp/` using Nitro 3.
 * Put callbacks and plugins in `server/mcp/index.ts` rather than `nuxt.config.ts`.
 * @example
 * export default defineNuxtConfig({
 *   modules: ["h3-mcp-tools/nuxt"],
 *   mcp: { route: "/rpc", autoImports: ["defineTool", "toolResult"] },
 * });
 */
export default defineNuxtModule<ModuleOptions>({
  meta: { name: "h3-mcp-tools", configKey: "mcp", compatibility: { nuxt: ">=4.7.0" } },
  setup({ autoImports, ...options }, nuxt) {
    if (getNitroVersion(nuxt) !== 3) {
      throw new Error(
        "h3-mcp-tools/nuxt requires Nitro 3. Add `nitro` to your app's dependencies.",
      );
    }

    const names = resolveImports(autoImports ?? true);
    nuxt.options.nitro.modules = [...(nuxt.options.nitro.modules ?? []), mcp];
    nuxt.options.nitro.mcp = options;
    if (nuxt.options.nitro.imports !== false) {
      addServerImports(
        names.map((name) => ({
          name,
          from: name === "defineMCPConfig" ? "h3-mcp-tools/nitro" : "h3-mcp-tools",
        })),
      );
    }

    // Run after the server builder. Nuxt would otherwise import the virtual ID as a file in its fetch types.
    nuxt.hook("ready", () => {
      nuxt.hook("server:routes", (routes) => {
        const index = routes.findIndex(({ handler }) => handler === ENDPOINT_ID);
        if (index !== -1) routes.splice(index, 1);
      });
    });
  },
});

function resolveImports(value: boolean | readonly AutoImportName[]): readonly AutoImportName[] {
  if (value === true) return AUTO_IMPORTS;
  if (value === false) return [];
  if (!Array.isArray(value))
    throw new TypeError("Set mcp.autoImports to a boolean or a list of server helper names");
  for (const name of value) {
    if (!AUTO_IMPORTS.includes(name)) {
      throw new TypeError(
        `Unknown mcp.autoImports entry "${name}". Choose from ${AUTO_IMPORTS.join(", ")}`,
      );
    }
  }
  return AUTO_IMPORTS.filter((name) => value.includes(name));
}
