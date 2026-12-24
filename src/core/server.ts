import { HTTPError } from "h3";
import type { EventHandlerWithFetch, H3Event } from "h3";
import type { JSONRPCOptions } from "h3-route-tools/json-rpc";
import type { ProtocolFailure } from "h3-route-tools/json-rpc/internal";

import { visible } from "./catalog.ts";
import type { Catalog } from "./catalog.ts";
import { checkedResult, page } from "./extensions.ts";
import type { Extensions } from "./extensions.ts";
import { MCPProtocolError, object, prefix, rpc, text, version } from "./protocol.ts";
import { validateRequestPolicy, validOrigin } from "./request-policy.ts";
import { readRound } from "./round.ts";
import { listenMethod } from "./subscriptions.ts";
import type { MCPSubscriptions } from "./subscriptions.ts";
import { checkMirrors } from "./tool-schema.ts";

/** HTTP request policy, discovery, subscriptions and diagnostics for the endpoint owner. */
export interface MCPServerOptions {
  readonly serverInfo?: {
    readonly name: string;
    readonly version: string;
    readonly title?: string;
    readonly description?: string;
    readonly websiteUrl?: string;
  };
  readonly instructions?: string;
  readonly pageSize?: number;
  readonly subscriptions?: MCPSubscriptions;
  /** Exact URL hosts, including non-default ports. Omit when the deployment already restricts hosts. */
  readonly allowedHosts?: readonly string[];
  /** Supplied origins need explicit permission. Set false only behind equivalent origin validation. */
  readonly origin?:
    | false
    | {
        /** Serialized HTTP(S) origins without a trailing slash. Empty by default. */
        readonly allow?: readonly string[];
        /** Accept clients that send no Origin header. Defaults to true. */
        readonly allowMissing?: boolean;
        /** Accept additional serialized HTTP(S) origins not in the list. */
        readonly validate?: (origin: string) => boolean;
      };
  readonly onError?: (failure: ProtocolFailure, event: H3Event) => void | Promise<void>;
}

const cache = { ttlMs: 0, cacheScope: "private" } as const;
type Method = ReturnType<typeof rpc.method>;

export function createServerEndpoint(
  catalog: Catalog,
  options: MCPServerOptions,
  extensions: Extensions,
): EventHandlerWithFetch {
  const { tools, prompts, scopes, resources, templates } = catalog;
  const { instructions, serverInfo, onError, pageSize = 100, subscriptions } = options;
  const complete = { resultType: "complete" } as const;
  const completions = [...prompts.values(), ...templates.values()].some(
    (entry) => entry.operation.complete,
  );
  const hasResources = resources.size > 0 || templates.size > 0;
  const capabilities = {
    extensions: extensions.settings.size ? Object.fromEntries(extensions.settings) : undefined,
    tools: tools.size ? { listChanged: subscriptions?.toolsListChanged } : undefined,
    prompts: prompts.size ? { listChanged: subscriptions?.promptsListChanged } : undefined,
    resources: hasResources
      ? {
          listChanged: subscriptions?.resourcesListChanged,
          subscribe: subscriptions?.resourceSubscriptions,
        }
      : undefined,
    completions: completions ? {} : undefined,
  };

  function list(key: string, select: (event: H3Event) => Promise<unknown[]>): Method {
    return rpc.method({
      async handler({ method, params }, event) {
        const entries = await select(event);
        const { items, nextCursor } = page(method, entries, object(params).cursor, pageSize);
        return { ...complete, ...cache, [key]: items, nextCursor };
      },
    });
  }

  const methods: Record<string, Method> = {
    "server/discover": rpc.method({
      handler: () => ({
        ...complete,
        ...cache,
        supportedVersions: [version],
        capabilities,
        instructions,
      }),
    }),
  };
  if (tools.size) {
    methods["tools/list"] = list("tools", (event) =>
      visible(tools.values(), scopes, (scope) => scope.listTools, event),
    );
    methods["tools/call"] = rpc.method({
      handler({ params, signal, protocol, channel }, event) {
        const { name, arguments: args = {} } = object(params);
        const { token } = protocol;
        return catalog.callTool(text(name), object(args), {
          event,
          signal,
          round: readRound(object(params), protocol.capabilities),
          onProgress:
            token === undefined
              ? undefined
              : (update) =>
                  channel.notify("notifications/progress", { ...update, progressToken: token }),
        });
      },
    });
  }
  if (prompts.size) {
    methods["prompts/list"] = list("prompts", (event) =>
      visible(prompts.values(), scopes, (scope) => scope.listPrompts, event),
    );
    methods["prompts/get"] = rpc.method({
      handler({ params, signal, protocol }, event) {
        const { name, arguments: args = {} } = object(params);
        const round = readRound(object(params), protocol.capabilities);
        return catalog.getPrompt(text(name), strings(args), { signal, event, round });
      },
    });
  }
  if (hasResources) {
    methods["resources/list"] = list("resources", (event) =>
      visible(resources.values(), scopes, (scope) => scope.listResources, event),
    );
    methods["resources/templates/list"] = list("resourceTemplates", (event) =>
      visible(templates.values(), scopes, (scope) => scope.listResourceTemplates, event),
    );
    methods["resources/read"] = rpc.method({
      handler({ params, signal, protocol }, event) {
        const round = readRound(object(params), protocol.capabilities);
        return catalog.readResource(text(object(params).uri), { event, signal, round });
      },
    });
  }
  if (completions) methods["completion/complete"] = completionMethod(catalog);
  if (subscriptions) {
    if (
      (subscriptions.toolsListChanged && !tools.size) ||
      (subscriptions.promptsListChanged && !prompts.size) ||
      ((subscriptions.resourcesListChanged || subscriptions.resourceSubscriptions) && !hasResources)
    )
      throw new TypeError(
        "Register the corresponding tools, prompts or resources before offering change notifications",
      );
    methods["subscriptions/listen"] = listenMethod(subscriptions);
  }
  const middleware = extensions.install(methods, pageSize);
  return rpc.endpoint(
    { methods, middleware: [dispatch, ...middleware], onError },
    requestPolicy(options),
  );

  // Check routing headers before a plugin can act on the target. Attach server metadata once,
  // including when middleware replaces a result or short-circuits the method.
  async function dispatch(
    call: Parameters<Method["handler"]>[0],
    event: H3Event,
    next: () => Promise<unknown>,
  ) {
    if (call.method === "tools/call") {
      const { name, arguments: args = {} } = object(call.params);
      const tool = tools.get(text(name));
      if (tool) checkMirrors(tool.operation.schema.mirrors, object(args), event.req.headers);
    } else extensions.checkName(call, event.req.headers);
    const result = checkedResult(await next());
    if (
      extensions.methods.has(call.method) &&
      (result.resultType === "task" || result.resultType === "input_required")
    )
      throw new TypeError(`Unexpected ${result.resultType} result for ${call.method}`);
    return serverInfo
      ? { ...result, _meta: { ...result._meta, [prefix + "serverInfo"]: serverInfo } }
      : result;
  }
}

// The transport checks supplied origins. Its h3 middleware runs first, even without that header.
function requestPolicy(
  options: MCPServerOptions,
): Pick<JSONRPCOptions, "allowedOrigins" | "middleware"> {
  validateRequestPolicy(options);
  const { allowedHosts, origin = {} } = options;
  const hosts = allowedHosts && new Set(allowedHosts);
  const { allow, allowMissing = true, validate } = origin === false ? {} : origin;
  const origins = new Set(allow);
  return {
    allowedOrigins:
      origin === false
        ? "*"
        : (value) =>
            origins.has(value) ||
            (validate !== undefined && validOrigin(value) && validate(value) === true),
    middleware: [
      (event) => {
        if (hosts && !hosts.has(event.url.host)) throw HTTPError.status(403, "Host not allowed");
        if (origin === false) return;
        event.res.headers.append("vary", "Origin");
        event.res.errHeaders.append("vary", "Origin");
        if (!allowMissing && !event.req.headers.has("origin"))
          throw HTTPError.status(403, "Origin required");
      },
    ],
  };
}

function completionMethod({ prompts, templates }: Catalog): Method {
  return rpc.method({
    async handler({ params, signal }, event) {
      const { ref, argument, context } = object(params);
      const target = object(ref);
      const prompt =
        target.type === "ref/prompt" ? prompts.get(text(target.name))?.operation : undefined;
      const template =
        target.type === "ref/resource" ? templates.get(text(target.uri))?.operation : undefined;
      const key = text(object(argument).name);
      const suggest = prompt?.complete ?? template?.complete;
      const declared = (key: string) =>
        prompt ? Object.hasOwn(prompt.arguments, key) : template?.variables.includes(key);
      if (!suggest || !declared(key)) throw new MCPProtocolError("params");
      const name = template?.name ?? text(target.name);
      const prior = context === undefined ? undefined : object(context).arguments;
      const resolved = prior === undefined ? undefined : strings(prior);
      if (resolved && !Object.keys(resolved).every(declared)) throw new MCPProtocolError("params");
      const completion = await suggest(
        {
          name,
          signal,
          argument: { name: key, value: text(object(argument).value) },
          context: resolved === undefined ? undefined : { arguments: resolved },
        },
        event,
      );
      const { values, total, hasMore } = completion;
      if (
        !Array.isArray(values) ||
        values.length > 100 ||
        [...values].some((value) => typeof value !== "string")
      )
        throw new TypeError("Expected at most 100 string completions");
      if (total !== undefined && (!Number.isSafeInteger(total) || total < values.length))
        throw new TypeError("Expected a completion total covering all returned values");
      if (hasMore !== undefined && typeof hasMore !== "boolean")
        throw new TypeError("Expected a boolean hasMore for completions");
      return { resultType: "complete", completion: { values, total, hasMore } };
    },
  });
}

function strings(value: unknown): Record<string, string> {
  const fields = object(value);
  if (!Object.values(fields).every((entry) => typeof entry === "string"))
    throw new MCPProtocolError("params");
  return fields as Record<string, string>;
}
