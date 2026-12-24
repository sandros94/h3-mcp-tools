import { H3, defineHandler } from "h3";
import type { EventHandlerWithFetch, H3EventContext } from "h3";

import { Catalog } from "./catalog.ts";
import type { PromptRegistration, Scope, ToolRegistration } from "./catalog.ts";
import { Extensions } from "./extensions.ts";
import type { MCPExtension, MCPProtocolMiddleware, MCPProtocolResult } from "./extensions.ts";
import { nativeCall } from "./operations.ts";
import type { MCPCallOptions, MCPOperationMiddleware } from "./operations.ts";
import type { MCPPromptArgument, MCPPromptDefinition, MCPPromptMessage } from "./prompt.ts";
import type { ResourceKeys } from "./resource-pattern.ts";
import type {
  MCPResourceDefinition,
  MCPResourceTemplateDefinition,
  MCPResourceResult,
} from "./resource.ts";
import type {
  ExplicitToolResult,
  MCPExtensionResult,
  MCPResult,
  MCPToolResult,
  MCPToolWork,
} from "./result.ts";
import type { InputRequired, MCPInputRequired } from "./round.ts";
import type { SchemaInput, SchemaOutput } from "./schema.ts";
import { createServerEndpoint } from "./server.ts";
import type { MCPServerOptions } from "./server.ts";
import type { MCPToolError, MCPToolValidate, ToolContract } from "./tool.ts";

export type Tools = Record<string, ToolRegistration>;
export type Prompts = Record<string, PromptRegistration>;
type ToolSchemas<T extends Tools> = { [K in keyof T]: T[K]["validate"] };
type PromptDescriptors<P extends Prompts> = { [K in keyof P]: P[K]["arguments"] };
type ToolInput<V> = V extends MCPToolValidate ? V : undefined;
type PromptInput<A> = A extends Readonly<Record<string, MCPPromptArgument>> ? A : undefined;

/** Server options and named definitions accepted by `defineMCP` and `defineMCPHandler`. */
export interface MCPOptions<
  T extends Tools = Tools,
  P extends Prompts = Prompts,
  B extends string = string,
  V = ToolSchemas<T>,
  A = PromptDescriptors<P>,
>
  extends MCPServerOptions, Omit<Scope, "entries" | "base"> {
  readonly base?: B;
  // Infer schemas and descriptors by name before typing callbacks. A forwarded MCPOptions
  // dictionary has already lost the association between each name and its definition.
  readonly tools?: {
    [K in keyof V]: { readonly validate?: V[K] | undefined } & ([string, ToolRegistration] extends [
      K,
      T[K & string],
    ]
      ? unknown
      : ToolContract<ToolInput<V[K]>, ReturnType<T[K & string]["handler"]>>);
  } & T;
  readonly prompts?: {
    [K in keyof A]: { readonly arguments?: A[K] | undefined } & ([
      string,
      PromptRegistration,
    ] extends [K, P[K & string]]
      ? unknown
      : MCPPromptDefinition<PromptInput<A[K]>>);
  } & P;
  readonly resources?: Readonly<Record<string, MCPResourceDefinition>>;
  readonly resourceTemplates?: Readonly<Record<string, MCPResourceTemplateDefinition>>;
}

/** An MCP server with a single catalog for HTTP and native calls. */
export class MCP<T extends Tools = {}, P extends Prompts = {}, const B extends string = ""> {
  #scope: Scope;
  readonly #extensions = new Extensions();
  readonly #options: MCPServerOptions;
  #prepared?: { catalog: Catalog; handler: EventHandlerWithFetch };
  #app?: H3;

  /** Mount this handler directly on an h3 route. */
  readonly endpoint: EventHandlerWithFetch = defineHandler((event) =>
    this.#prepare().handler(event),
  );

  constructor(options: MCPOptions = {}) {
    const {
      tools,
      prompts,
      resources,
      resourceTemplates,
      base,
      resourceBaseURI,
      middleware,
      listTools,
      listPrompts,
      listResources,
      listResourceTemplates,
      ...server
    } = options;
    if (
      server.pageSize !== undefined &&
      (!Number.isSafeInteger(server.pageSize) || server.pageSize <= 0)
    )
      throw new TypeError("Expected a positive integer pageSize");
    this.#options = server;
    this.#scope = {
      base,
      resourceBaseURI,
      middleware,
      listTools,
      listPrompts,
      listResources,
      listResourceTemplates,
      entries: [],
    };
    for (const [name, definition] of Object.entries(tools ?? {}))
      this.#add({ kind: "tool", name, definition });
    for (const [name, definition] of Object.entries(prompts ?? {}))
      this.#add({ kind: "prompt", name, definition });
    for (const [uri, definition] of Object.entries(resources ?? {})) this.resource(uri, definition);
    for (const [path, definition] of Object.entries(resourceTemplates ?? {}))
      this.resourceTemplate(path, definition);
  }

  /** Add middleware to all operations on this host, including mounted children. */
  use(middleware: MCPOperationMiddleware): this {
    if (this.#prepared) throw new Error("MCP registration is frozen");
    this.#scope = { ...this.#scope, middleware: [...(this.#scope.middleware ?? []), middleware] };
    return this;
  }

  /** Register a protocol extension on the root server. Only its settings appear in discovery.
   * @example server.extension("com.example/builds", { methods: { "builds/list": { handler: () => ({ resultType: "complete", builds: [] }) } } })
   */
  extension(id: string, extension: MCPExtension): this {
    if (this.#prepared) throw new Error("MCP registration is frozen");
    this.#extensions.add(id, extension);
    for (const [name, definition] of Object.entries(extension.resources ?? {}))
      this.#add({ kind: "resource", name, definition, extension: id });
    return this;
  }

  /** Wrap registered HTTP methods after envelope checks. Use `use` for operations shared with native callers. */
  useProtocol(middleware: MCPProtocolMiddleware): this {
    if (this.#prepared) throw new Error("MCP registration is frozen");
    this.#extensions.middleware.push(middleware);
    return this;
  }

  /** Register a tool and retain its name and schemas on the returned instance. */
  tool<
    K extends string,
    D extends ToolRegistration,
    V extends MCPToolValidate | undefined = undefined,
  >(
    name: K,
    definition: ToolContract<V, ReturnType<NoInfer<D>["handler"]>> & D,
  ): MCP<Add<T, Record<K, D>>, P, B> {
    this.#add({ kind: "tool", name, definition });
    // SAFETY: #add registered this exact tool and key on the same host.
    return this as unknown as MCP<Add<T, Record<K, D>>, P, B>;
  }

  /** Register a prompt by name and infer its arguments from their descriptors. */
  prompt<
    K extends string,
    const D extends PromptRegistration,
    const A extends Readonly<Record<string, MCPPromptArgument>> | undefined = undefined,
  >(name: K, definition: MCPPromptDefinition<A> & D): MCP<T, Add<P, Record<K, D>>, B> {
    this.#add({ kind: "prompt", name, definition });
    // SAFETY: #add registered this exact prompt and key on the same host.
    return this as unknown as MCP<T, Add<P, Record<K, D>>, B>;
  }

  /** Register a concrete URI or a reference relative to a resource base. */
  resource(uri: string, definition: MCPResourceDefinition): this {
    this.#add({ kind: "resource", name: uri, definition });
    return this;
  }

  /** Register a template such as `issues/:id`, `issues/{id}.json` or `issues?id={id}`. */
  resourceTemplate<const Path extends string>(
    path: Path,
    definition: MCPResourceTemplateDefinition<ResourceKeys<NoInfer<Path>>>,
  ): this {
    // SAFETY: The catalog supplies the variables of this path only to its own callbacks.
    this.#add({
      kind: "path",
      name: path,
      definition: definition as MCPResourceTemplateDefinition,
    });
    return this;
  }

  /** @internal File discovery supplies a URI or URI template, not a path with h3 aliases. */
  ["~resource"](uri: string, definition: MCPResourceTemplateDefinition): void {
    this.#add({ kind: uri.includes("{") ? "template" : "resource", name: uri, definition });
  }

  /** Mount a snapshot. Later changes to the child do not affect this host. */
  mount<K extends string, U extends Tools, Q extends Prompts, C extends string>(
    name: K,
    child: MCP<U, Q, C>,
  ): MCP<Add<T, Prefix<Join<K, C>, U>>, Add<P, Prefix<Join<K, C>, Q>>, B> {
    if (child.#extensions.settings.size || child.#extensions.middleware.length)
      throw new TypeError(
        "Register protocol extensions and middleware on the root server, not a mounted child",
      );
    this.#add({
      kind: "mount",
      name,
      scope: { ...child.#scope, entries: [...child.#scope.entries] },
    });
    // SAFETY: Catalog applies the mount name and child base in the same order as Join.
    return this as unknown as MCP<Add<T, Prefix<Join<K, C>, U>>, Add<P, Prefix<Join<K, C>, Q>>, B>;
  }

  /** Install a plugin on this host. Use mount for isolation. */
  register<U extends Tools, Q extends Prompts>(
    plugin: MCPPlugin<U, Q>,
  ): MCP<Add<T, U>, Add<P, Q>, B> {
    if (this.#prepared) throw new Error("MCP registration is frozen");
    // SAFETY: The plugin sees only the registrations it contributes to this host.
    const host = this as unknown as MCP;
    if (plugin(host) !== host) throw new TypeError("An MCP plugin must return its host");
    // SAFETY: The returned host is this instance extended with the plugin's registrations.
    return this as unknown as MCP<Add<T, U>, Add<P, Q>, B>;
  }

  /** Prepare and seal the catalog now instead of on first use. */
  freeze(): this {
    this.#prepare();
    return this;
  }

  /** Handle a standalone Fetch request. */
  fetch(request: Request): Promise<Response> {
    return this.endpoint.fetch(request);
  }

  /** Dispatch through a local h3 app without a network request. */
  async request(
    request: Request | URL | string,
    options?: RequestInit,
    context?: H3EventContext,
  ): Promise<Response> {
    this.#app ??= new H3().all("/**", this.endpoint);
    return this.#app.request(request, options, context);
  }

  /** Invoke a tool locally, without reading the supplied event's body. */
  async callTool<const N extends string>(
    name: N & Known<N, Prefix<B, T>>,
    args: ToolArgs<Lookup<NoInfer<N>, Prefix<B, T>>>,
    options?: MCPCallOptions,
  ): Promise<ToolResponse<ToolLookup<N, Prefix<B, T>>>> {
    const result = await this.#prepare().catalog.callTool(name, args, nativeCall(options));
    // SAFETY: The catalog checks the selected outcome and validates the tool's final data.
    return result as ToolResponse<ToolLookup<N, Prefix<B, T>>>;
  }

  /** Expand a prompt using its declared string arguments. */
  async getPrompt<const N extends string>(
    name: N & Known<N, Prefix<B, P>>,
    args: PromptArgs<Lookup<NoInfer<N>, Prefix<B, P>>>,
    options?: MCPCallOptions,
  ): Promise<
    MCPInputRequired | (MCPResult & { description?: string; messages: readonly MCPPromptMessage[] })
  > {
    return this.#prepare().catalog.getPrompt(name, args, nativeCall(options));
  }

  /** Read an absolute URI locally. Exact registrations precede templates. */
  async readResource(
    uri: string,
    options?: MCPCallOptions,
  ): Promise<MCPInputRequired | MCPResourceResult> {
    return this.#prepare().catalog.readResource(uri, nativeCall(options));
  }

  #add(entry: Scope["entries"][number]) {
    if (this.#prepared) throw new Error("MCP registration is frozen");
    this.#scope.entries.push(entry);
  }

  #prepare() {
    if (!this.#prepared) {
      const catalog = new Catalog(this.#scope, this.#extensions.settings);
      this.#prepared = {
        catalog,
        handler: createServerEndpoint(catalog, this.#options, this.#extensions),
      };
    }
    return this.#prepared;
  }
}

/**
 * Create a server for composition and native calls. Registration closes on first use or `freeze()`.
 * Mount `server.endpoint` on h3. For a route that only needs the handler, use {@link defineMCPHandler}.
 *
 * @example
 * const issues = defineMCP({ tools: { lookup } });
 * const server = defineMCP().mount("issues", issues);
 * await server.callTool("issues.lookup", { id: "42" });
 */
export function defineMCP<
  T extends Tools = {},
  const P extends Prompts = {},
  const B extends string = "",
  V = ToolSchemas<T>,
  const A = PromptDescriptors<P>,
>(options: MCPOptions<T, P, B, V, A> = {}): MCP<T, P, B> {
  return new MCP<T, P, B>(options);
}

/**
 * Return the h3 handler of `defineMCP(options)`. Use it as a route or call `handler.fetch(request)`.
 *
 * @example
 * export default defineMCPHandler({
 *   tools: { ping: defineTool({ handler: () => "pong" }) },
 * });
 */
export function defineMCPHandler<
  T extends Tools = {},
  const P extends Prompts = {},
  V = ToolSchemas<T>,
  const A = PromptDescriptors<P>,
>(options?: MCPOptions<T, P, string, V, A>): EventHandlerWithFetch {
  return defineMCP<T, P, string, V, A>(options).endpoint;
}

/** A plugin extends the current host and returns it for type inference. */
export type MCPPlugin<T extends Tools = {}, P extends Prompts = {}> = (mcp: MCP) => MCP<T, P>;

/** Wrap an imperative plugin as a reusable options factory. */
/* @__NO_SIDE_EFFECTS__ */
export function defineMCPPlugin<O, T extends Tools, P extends Prompts>(
  setup: (mcp: MCP, options: O) => MCP<T, P>,
): (options: O) => MCPPlugin<T, P> {
  return (options) => (mcp) => setup(mcp, options);
}

// #region internal

// The catalog keeps the first registration for each public name.
type Add<Existing, Next> = Existing & Omit<Next, keyof Existing>;
type Join<A extends string, B extends string> = A extends "" ? B : B extends "" ? A : `${A}.${B}`;
type Prefix<B extends string, T> = { [K in keyof T & string as Join<B, K>]: T[K] };
type Known<N extends string, T> = string extends N ? string : keyof T;
type Lookup<N extends string, T> = N extends keyof T ? T[N] : unknown;
// A dynamic name can select any registered handler, including one returning an extension result.
type ToolLookup<N extends string, T> = string extends N ? T[keyof T] : Lookup<N, T>;
type ToolArgs<D> = unknown extends D
  ? Record<string, unknown>
  : D extends { validate: { input: infer S } }
    ? SchemaInput<S>
    : Record<string, never>;
type ToolResponse<D> =
  | MCPInputRequired
  | MCPToolResult<ToolOutput<D>>
  | (D extends { handler: (...args: never[]) => infer R } ? Alternative<Awaited<R>> : never);
type Alternative<T> = T extends MCPExtensionResult<infer R> ? R : never;
type ToolOutput<D> = D extends { validate: { output: infer S } }
  ? SchemaOutput<S>
  : D extends { handler: (...args: never[]) => infer R }
    ? Structured<Exclude<FinalValue<Awaited<R>>, MCPToolError | InputRequired>>
    : unknown;
type FinalValue<R> =
  R extends MCPExtensionResult<MCPProtocolResult>
    ? never
    : R extends MCPToolWork<infer T>
      ? Awaited<T>
      : R;
type Structured<R> =
  R extends ExplicitToolResult<infer T> ? T : R extends string | void ? never : R;
type PromptArgs<D> = D extends PromptRegistration
  ? Parameters<MCPPromptDefinition<PromptInput<D["arguments"]>>["handler"]>[0]["arguments"]
  : Record<string, string>;

// #endregion
