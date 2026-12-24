import { defineErrors, defineProtocol } from "h3-route-tools/json-rpc/internal";

export const version = "2026-07-28";
export const prefix = "io.modelcontextprotocol/";

/** Errors in the request or protocol, not execution failures reported by a tool. */
const ProtocolErrors = defineErrors({
  header: { code: -32020, message: "Header mismatch", status: 400 },
  metadata: { code: -32602, message: "Missing or invalid request metadata", status: 400 },
  capability: {
    code: -32021,
    message: "Missing required client capability",
    status: 400,
    data: (requiredCapabilities: Record<string, unknown>) => ({ requiredCapabilities }),
  },
  version: {
    code: -32022,
    message: "Unsupported protocol version",
    status: 400,
    data: (requested: string) => ({ requested, supported: [version] }),
  },
  params: { code: -32602, message: "Invalid params" },
  cursor: { code: -32602, message: "Invalid cursor" },
  tool: { code: -32602, message: "Unknown tool" },
  prompt: { code: -32602, message: "Unknown prompt" },
  resource: { code: -32602, message: "Unknown resource", data: (uri: string) => ({ uri }) },
});

/** A deliberate JSON-RPC failure. Use -32602 for invalid params, an assigned MCP code for a protocol failure, or an application code outside the reserved range. */
export class MCPRequestError extends Error {
  readonly #code: number;
  readonly data?: unknown;
  readonly status: number;

  constructor(code: number, message: string, options: { data?: unknown; status?: number } = {}) {
    super(message);
    // MCP allocates server errors in -32099..-32000. Two retired codes cannot be reused.
    if (
      !Number.isInteger(code) ||
      (code >= -32768 && code < -32099 && code !== -32602) ||
      code === -32002 ||
      code === -32042
    )
      throw new TypeError(
        "Expected an MCP error code, -32602 or an integer outside the JSON-RPC reserved range",
      );
    const { status = 200, data } = options;
    if (!Number.isInteger(status) || (status !== 200 && (status < 400 || status > 599)))
      throw new TypeError("Expected HTTP 200 or an error status for the MCP request");
    this.name = "MCPRequestError";
    this.#code = code;
    this.status = status;
    this.data = data;
  }

  get code(): number {
    return this.#code;
  }

  static isRequestError(error: unknown): error is MCPRequestError {
    return typeof error === "object" && error !== null && #code in error;
  }
}

export class MCPProtocolError extends ProtocolErrors {
  static override isProtocolError(value: unknown): value is InstanceType<typeof ProtocolErrors> {
    return ProtocolErrors.isProtocolError(value) || MCPRequestError.isRequestError(value);
  }
}

export const rpc = defineProtocol({
  errors: MCPProtocolError,
  status: { methodNotFound: 404 },
  validID: (id) => typeof id === "string" || Number.isInteger(id),
  inspect({ method, params }, event) {
    const headers = event.req.headers;
    const requested = headers.get("mcp-protocol-version");
    if (!requested || headers.get("mcp-method") !== method) throw new MCPProtocolError("header");
    const meta = isObject(params) ? params._meta : undefined;
    const revision = isObject(meta) ? meta[prefix + "protocolVersion"] : undefined;
    const capabilities = isObject(meta) ? meta[prefix + "clientCapabilities"] : undefined;
    if (
      typeof revision !== "string" ||
      !isObject(capabilities) ||
      !isObject(meta) ||
      !isObject(params)
    )
      throw new MCPProtocolError("metadata");
    if (revision !== requested) throw new MCPProtocolError("header");
    if (revision !== version) throw new MCPProtocolError("version", revision);

    const key =
      method === "resources/read"
        ? "uri"
        : method === "tools/call" || method === "prompts/get"
          ? "name"
          : undefined;
    if (
      key &&
      (typeof params[key] !== "string" || decodeHeader(headers.get("mcp-name")) !== params[key])
    )
      throw new MCPProtocolError("header");
    const token = meta.progressToken;
    if (
      token !== undefined &&
      typeof token !== "string" &&
      !(typeof token === "number" && Number.isSafeInteger(token))
    )
      throw new MCPProtocolError("params");
    return { protocol: { capabilities, token, meta } };
  },
});

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function object(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new MCPProtocolError("params");
  return value;
}

export function text(value: unknown): string {
  if (typeof value !== "string") throw new MCPProtocolError("params");
  return value;
}

/** Decode exactly once. A literal sentinel must itself arrive encoded. */
export function decodeHeader(value: string | null): string | null {
  if (value === null) return null;
  if (/[^\t\x20-\x7e]/.test(value)) throw new MCPProtocolError("header");
  if (!value.startsWith("=?base64?") || !value.endsWith("?=")) return value;
  try {
    const encoded = value.slice(9, -2);
    const raw = atob(encoded);
    if (btoa(raw) !== encoded) throw new TypeError("Invalid Base64");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      Uint8Array.from(raw, (c) => c.charCodeAt(0)),
    );
  } catch {
    throw new MCPProtocolError("header");
  }
}
