import type { H3, H3Event } from "h3";
import { MCPRequestError } from "h3-mcp-tools";
import type { MCPPlugin } from "h3-mcp-tools";
import type { GenerateJWKReturn } from "unjwt/jwk";
import { isJWTError, verify } from "unjwt/jws";

interface AccessOptions {
  defaultScope: string;
  issuer: string;
  resource: string;
  clientId: string;
  publicKey: GenerateJWKReturn<"ES256">["publicKey"];
}

export function createAccess(
  app: H3,
  { issuer, resource, clientId, publicKey, defaultScope }: AccessOptions,
) {
  const metadata = "/.well-known/oauth-protected-resource/mcp";
  app.get(metadata, () => ({
    resource,
    authorization_servers: [issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [defaultScope],
  }));

  // Only HTTP bearer tokens establish an MCP identity. Browser cookies belong to the issuer.
  const plugin: MCPPlugin = (host) =>
    host.useProtocol(async (_call, event) => {
      const header = event.req.headers.get("authorization");
      if (header === null) return;
      const token = /^Bearer +([^\s,]+)$/i.exec(header)?.[1];
      if (!token) challenge(event, "invalid_request");

      try {
        const { payload } = await verify(token, publicKey, {
          algorithms: ["ES256"],
          issuer,
          audience: resource,
          subject: "editor",
          typ: "at+jwt",
          requiredClaims: ["exp", "iat", "jti", "client_id", "scope"],
        });
        if (payload.client_id !== clientId || typeof payload.scope !== "string")
          challenge(event, "invalid_token");
        event.context.editorScopes = payload.scope;
      } catch (error) {
        if (!isJWTError(error)) throw error;
        challenge(event, "invalid_token");
      }
    });

  function requireScope(event: H3Event, scope: string) {
    const granted = event.context.editorScopes;
    if (typeof granted !== "string") challenge(event, undefined, scope);
    if (!granted.split(" ").includes(scope)) challenge(event, "insufficient_scope", scope);
  }

  function challenge(
    event: H3Event,
    error?: "invalid_token" | "insufficient_scope" | "invalid_request",
    scope?: string,
  ): never {
    const status = error
      ? { invalid_token: 401, insufficient_scope: 403, invalid_request: 400 }[error]
      : 401;
    const params = [`resource_metadata="${issuer}${metadata}"`];
    if (error) params.push(`error="${error}"`);
    if (scope) params.push(`scope="${scope}"`);
    event.res.errHeaders.set("WWW-Authenticate", `Bearer ${params.join(", ")}`);
    throw new MCPRequestError(status, error ?? "Authorization required", { status });
  }

  return {
    plugin,
    requireScope,
    user: (event: H3Event) =>
      typeof event.context.editorScopes === "string" ? "editor" : undefined,
  };
}
