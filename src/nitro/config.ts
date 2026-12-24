import type { MCPOptions, MCPPlugin, Prompts, Tools } from "../core/mcp.ts";

/** Runtime options for the discovered server. Each field replaces its inline default. */
export interface MCPConfig extends MCPOptions {
  /** Install these plugins in order before the default exports in `plugins/`. */
  readonly plugins?: readonly MCPPlugin[];
}

/**
 * Type the default export of `server/mcp/index.ts`. Use this optional file for
 * plugins, callbacks and other options that need to run in the server.
 * @example
 * export default defineMCPConfig({
 *   listTools: (tools, event) => event.context.user ? tools : [],
 * });
 */
/* @__NO_SIDE_EFFECTS__ */
export function defineMCPConfig<T extends Tools, const P extends Prompts, V, const A>(
  config: MCPOptions<T, P, string, V, A> & Pick<MCPConfig, "plugins">,
): MCPConfig {
  return config;
}
