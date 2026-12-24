import type { H3Event } from "h3";

import { observer } from "./middleware.ts";
import type { Middleware } from "./middleware.ts";
import { progressSequence } from "./progress.ts";
import { decodeHeader, isObject, MCPProtocolError, object, rpc } from "./protocol.ts";
import type { MCPResourceDefinition } from "./resource.ts";

/** A checked HTTP request. The method owns validation of its raw parameters. */
export interface MCPProtocolCall {
  readonly method: string;
  readonly id: string | number;
  readonly params: Readonly<Record<string, unknown>>;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly clientCapabilities: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
}

/** A method can send related notifications. The first notification commits HTTP 200. */
export interface MCPExtensionCall extends MCPProtocolCall {
  readonly notify: (method: string, params: Record<string, unknown>) => Promise<void>;
  /** Apply the endpoint's page size and this method's cursor after filtering. */
  readonly page: <T>(entries: readonly T[]) => { items: T[]; nextCursor?: string };
}

/** A protocol result, without the JSON-RPC envelope. Extensions can define new discriminators. */
export interface MCPProtocolResult {
  readonly resultType: string;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

/** Observe HTTP dispatch or throw MCPRequestError. Only next() can supply a result. */
export type MCPProtocolMiddleware = Middleware<MCPProtocolCall, never, MCPProtocolResult>;

/** Set nameParam when Mcp-Name must mirror a string parameter, for example `taskId`. */
export interface MCPExtensionMethod {
  readonly nameParam?: string;
  readonly handler: (
    call: MCPExtensionCall,
    event: H3Event,
  ) => MCPProtocolResult | Promise<MCPProtocolResult>;
}

/** Only settings appear under capabilities.extensions. Method names are global to the endpoint. */
export interface MCPExtension {
  readonly settings?: Readonly<Record<string, unknown>>;
  /** Concrete resources the extension depends on. A previous owner of a URI prevents startup. */
  readonly resources?: Readonly<Record<string, MCPResourceDefinition>>;
  readonly methods?: Readonly<Record<string, MCPExtensionMethod>>;
}

export const tasksId = "io.modelcontextprotocol/tasks";
export const skillsId = "io.modelcontextprotocol/skills";

const coreMethods = new Set([
  "server/discover",
  "tools/list",
  "tools/call",
  "prompts/list",
  "prompts/get",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "completion/complete",
  "subscriptions/listen",
]);

// MCP extension identifiers are _meta keys with a mandatory vendor prefix.
const identifier =
  /^(?:[a-z](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z](?:[a-z0-9-]*[a-z0-9])?\/[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i;

type Method = ReturnType<typeof rpc.method>;
type Call = Parameters<Method["handler"]>[0];

/** Endpoint-wide contributions, separate from the catalog snapshots taken by mount(). */
export class Extensions {
  readonly settings = new Map<string, Readonly<Record<string, unknown>>>();
  readonly methods = new Map<string, MCPExtensionMethod>();
  readonly middleware: MCPProtocolMiddleware[] = [];

  add(id: string, { settings = {}, methods = {} }: MCPExtension) {
    if (!identifier.test(id)) throw new TypeError(`Invalid MCP extension identifier: ${id}`);
    if (this.settings.has(id)) throw new TypeError(`Duplicate MCP extension: ${id}`);
    if (!isObject(settings)) throw new TypeError(`Expected an object for ${id} settings`);
    for (const name of Object.keys(methods)) {
      if (
        !/^[\x21-\x7e]+$/.test(name) ||
        name.startsWith("rpc.") ||
        (id !== tasksId && name.startsWith("tasks/")) ||
        (id !== skillsId && (name.startsWith("skills/") || name === "resources/directory/read")) ||
        coreMethods.has(name) ||
        this.methods.has(name)
      )
        throw new TypeError(`Reserved or duplicate MCP method: ${name}`);
    }
    this.settings.set(id, settings);
    for (const [name, method] of Object.entries(methods)) this.methods.set(name, method);
  }

  install(methods: Record<string, Method>, pageSize: number) {
    for (const [name, definition] of this.methods) {
      const method = rpc.method({
        handler(call, event) {
          const checked = request(call);
          return definition.handler(
            {
              ...checked,
              notify: requestNotifier(call),
              page: (items) => page(name, items, checked.params.cursor, pageSize),
            },
            event,
          );
        },
      });
      Object.defineProperty(methods, name, { value: method, enumerable: true });
    }
    return this.middleware.map((layer) => {
      const observe = observer(layer, (value) => checkedResult(JSON.parse(JSON.stringify(value))));
      return (call: Call, event: H3Event, next: () => Promise<unknown>) => {
        const { signal, ...data } = request(call);
        return observe({ ...structuredClone(data), signal }, event, next);
      };
    });
  }

  checkName(call: Call, headers: Headers) {
    const key = this.methods.get(call.method)?.nameParam;
    if (key === undefined) return;
    const value = object(call.params)[key];
    if (typeof value !== "string" || decodeHeader(headers.get("mcp-name")) !== value)
      throw new MCPProtocolError("header");
  }
}

/** Reject a request that does not advertise the required extension. Returns the client's settings. */
export function requireClientExtension(
  capabilities: Readonly<Record<string, unknown>> | undefined,
  id: string,
): Readonly<Record<string, unknown>> {
  const extensions = capabilities?.extensions;
  const offered = isObject(extensions) ? extensions[id] : undefined;
  // Tasks supports only the initial revision. Third-party extensions interpret their own settings.
  if (!isObject(offered) || (id === tasksId && offered.revision !== undefined))
    throw new MCPProtocolError("capability", { extensions: { [id]: {} } });
  return offered;
}

export function page<T>(key: string, entries: readonly T[], cursor: unknown, size: number) {
  let offset = 0;
  if (cursor !== undefined) {
    try {
      if (typeof cursor !== "string") throw new MCPProtocolError("cursor");
      const decoded = atob(cursor);
      offset = Number(decoded.slice(key.length + 1));
      if (
        decoded !== `${key}:${offset}` ||
        !Number.isSafeInteger(offset) ||
        offset <= 0 ||
        offset > entries.length
      )
        throw new MCPProtocolError("cursor");
    } catch {
      throw new MCPProtocolError("cursor");
    }
  }
  const end = offset + size;
  return {
    items: entries.slice(offset, end),
    nextCursor: end < entries.length ? btoa(`${key}:${end}`) : undefined,
  };
}

const subscriptionNotifications = new Set([
  "notifications/subscriptions/acknowledged",
  "notifications/tools/list_changed",
  "notifications/prompts/list_changed",
  "notifications/resources/list_changed",
  "notifications/resources/updated",
  "notifications/tasks",
]);

function requestNotifier({ channel, protocol }: Call): MCPExtensionCall["notify"] {
  const check = progressSequence();
  return async (method, params) => {
    if (subscriptionNotifications.has(method) || method.startsWith("notifications/tasks/"))
      throw new TypeError(`Cannot send ${method} on a request stream`);
    if (method === "notifications/progress") {
      const { token } = protocol;
      if (token === undefined || params.progressToken !== token)
        throw new TypeError("Expected the progress token from the current request");
      return channel.notify(method, { ...check(params), progressToken: token });
    }
    return channel.notify(method, params);
  };
}

function request({ method, id, params, protocol, signal }: Call): MCPProtocolCall {
  return {
    method,
    id,
    params: object(params),
    meta: protocol.meta,
    clientCapabilities: protocol.capabilities,
    signal,
  };
}

export function checkedResult(result: unknown): MCPProtocolResult {
  if (
    !isObject(result) ||
    !Object.prototype.propertyIsEnumerable.call(result, "resultType") ||
    typeof result.toJSON === "function" ||
    typeof result.resultType !== "string" ||
    !result.resultType ||
    (result._meta !== undefined && !isObject(result._meta))
  )
    throw new TypeError("Expected an MCP protocol result with a resultType");
  // SAFETY: The discriminator and optional metadata were checked above.
  return result as unknown as MCPProtocolResult;
}
