import type { Nitro, NitroModule } from "nitro/types";
import { join } from "pathe";
import { escapePath, glob } from "tinyglobby";

import { resolveOptions } from "./options.ts";
import type { MCPNitroOptions } from "./options.ts";

export { defineMCPConfig } from "./config.ts";
export type { MCPConfig } from "./config.ts";
export type { MCPNitroOptions } from "./options.ts";

declare module "nitro/types" {
  interface NitroOptions {
    mcp?: MCPNitroOptions;
  }
}

/**
 * Serve one MCP endpoint from Nitro's scan directories. With `serverDir: "./server"`,
 * `server/mcp/index.ts` can default-export `defineMCPConfig({ plugins, ...options })`.
 * Each file in `server/mcp/plugins/` default-exports a plugin for the same host.
 * `tools/issues/lookup.ts` registers `issues.lookup`, as does `tools/issues/lookup/index.ts`.
 * Set `name` on a tool or prompt to replace its file-derived name.
 * Resource paths resolve against `baseURI` or `resourceBaseURI`.
 * Use `resources/issues/[id].ts` for a template. A definition's
 * `uri` replaces the file path, for example `repo://tracker/issues?id={id}`.
 * @example
 * import mcp from "h3-mcp-tools/nitro";
 * export default defineConfig({
 *   serverDir: "./server",
 *   modules: [mcp],
 *   mcp: { route: "/rpc" },
 * });
 */
const mcp: NitroModule = {
  name: "h3-mcp-tools",
  setup(nitro) {
    if (nitro.options.preset === "nitro-prerender") return;

    const options = resolveOptions(nitro.options.mcp);
    const handler = "#h3-mcp-tools/endpoint";
    nitro.options.virtual[handler] = () => renderEndpoint(nitro, options);
    nitro.options.handlers.push({ handler, route: options.route, lazy: true });

    // Imported files already trigger rebuilds. Watch their directories for new registrations.
    if (nitro.options.dev) {
      nitro.options.buildPlugins.push({
        name: "h3-mcp-tools:watch",
        buildStart(this: { addWatchFile(path: string): void }) {
          for (const cwd of nitro.options.scanDirs) this.addWatchFile(join(cwd, options.dir));
        },
      });
    }
  },
};

export default mcp;

// Generate imports, not descriptors. Importing user modules here would execute server code at build time.
async function renderEndpoint(
  { options }: Nitro,
  { dir, inline }: ReturnType<typeof resolveOptions>,
): Promise<string> {
  const module = ['import { defineMCP } from "h3-mcp-tools";'];
  const registrations: string[] = [];
  const prefix = escapePath(dir);
  let config: string | undefined;

  for (const cwd of options.scanDirs) {
    const files = await glob(
      [
        `${prefix}/index.{ts,mts,js,mjs}`,
        `${prefix}/{plugins,tools,prompts,resources}/**/*.{ts,mts,js,mjs}`,
      ],
      {
        cwd,
        ignore: ["**/*.{test,spec,d}.{ts,mts,js,mjs}", ...options.ignore],
      },
    );

    for (const file of files.sort()) {
      const specifier = JSON.stringify(join(cwd, file));
      const key = file.slice(dir.length + 1, file.lastIndexOf("."));

      if (key === "index") {
        config ??= specifier;
        continue;
      }

      const kind = key.slice(0, key.indexOf("/"));
      const path = key.slice(kind.length + 1).replace(/\/index$/, "");
      const binding = `definition${registrations.length}`;
      module.push(`import ${binding} from ${specifier};`);

      if (kind === "plugins") {
        registrations.push(`server.register(${binding});`);
      } else if (kind === "resources") {
        registrations.push(resourceRegistration(binding, path));
      } else {
        const method = kind === "tools" ? "tool" : "prompt";
        registrations.push(
          `server.${method}(${binding}.name ?? ${JSON.stringify(path.replaceAll("/", "."))}, ${binding});`,
        );
      }
    }
  }

  const defaults = JSON.stringify(inline);
  if (config) {
    module.unshift(`import config from ${config};`);
    module.push(
      "const { plugins = [], ...options } = config;",
      `const server = defineMCP({ ...${defaults}, ...options });`,
      "for (const plugin of plugins) server.register(plugin);",
    );
  } else {
    module.push(`const server = defineMCP(${defaults});`);
  }

  return [...module, ...registrations, "export default server.endpoint;"].join("\n");
}

function resourceRegistration(binding: string, path: string): string {
  const route = path
    .split("/")
    .filter((part) => !/^\([^)]+\)$/.test(part))
    .join("/");
  const template = route.replace(/\[(\w+)\]/g, "{$1}");
  const valid = route && !/[?#{}]|\]\+/.test(route) && !/[[\]]/.test(template);
  const fallback = valid ? ` ?? ${JSON.stringify(template)}` : "";
  const message = `Set uri on the resource in ${path} or use a simple [id] variable`;

  return `{
    const uri = ${binding}.uri${fallback};
    ${valid ? "" : `if (uri === undefined) throw new TypeError(${JSON.stringify(message)});`}
    if (uri.includes("{")) server.resourceTemplate(uri, ${binding});
    else server.resource(uri, ${binding});
  }`;
}
