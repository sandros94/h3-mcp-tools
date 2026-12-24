import { isAbsolute, normalize } from "pathe";

import type { MCPOptions } from "../core/mcp.ts";
import { validateRequestPolicy } from "../core/request-policy.ts";

export const ENDPOINT_ID = "#h3-mcp-tools/endpoint";

const INLINE = [
  "serverInfo",
  "instructions",
  "pageSize",
  "base",
  "resourceBaseURI",
  "allowedHosts",
] as const;

/** Static defaults for one MCP server. Put executable options in the server's `index.ts`. */
export interface MCPNitroOptions extends Pick<MCPOptions, (typeof INLINE)[number]> {
  /** One literal route, relative to Nitro's base URL. Defaults to `/mcp`. */
  readonly route?: `/${string}`;
  /** Directory relative to each Nitro server scan directory. Defaults to `mcp`. */
  readonly dir?: string;
  /** Put an origin predicate in `defineMCPConfig` instead. */
  readonly origin?: false | Omit<Exclude<MCPOptions["origin"], false | undefined>, "validate">;
}

export function resolveOptions(options: MCPNitroOptions = {}) {
  const { route = "/mcp", dir = "mcp", ...inline } = options;
  if (
    !/^\/(?:[\w.~-]+(?:\/[\w.~-]+)*)?$/.test(route) ||
    route.split("/").some((part) => part === "." || part === "..")
  ) {
    throw new TypeError(`Expected a literal path for mcp.route, received ${route}`);
  }

  const directory = normalize(dir);
  if (isAbsolute(directory) || /^\.{1,2}(?:\/|$)/.test(directory)) {
    throw new TypeError(`Expected a relative subdirectory for mcp.dir, received ${dir}`);
  }

  for (const key of Object.keys(inline)) {
    if (key !== "origin" && !INLINE.some((name) => name === key)) {
      throw new TypeError(`Set ${key} in ${directory}/index.ts instead of mcp.${key}`);
    }
  }

  validateRequestPolicy(inline);
  if (inline.origin) {
    for (const key of Object.keys(inline.origin)) {
      if (key !== "allow" && key !== "allowMissing")
        throw new TypeError(`Set origin.${key} in ${directory}/index.ts`);
    }
  }

  return { route, dir: directory.replace(/\/$/, ""), inline };
}
