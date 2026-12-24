import { createHash, randomBytes } from "node:crypto";

import {
  assertBodySize,
  clearSession,
  getSession,
  html,
  HTTPError,
  noContent,
  redirect,
  requireBasicAuth,
  updateSession,
} from "h3";
import type { H3, H3Event, SessionConfig } from "h3";
import { generateJWK } from "unjwt/jwk";
import { sign } from "unjwt/jws";

interface OAuthOptions {
  issuer: string;
  resource: string;
  clientId: string;
  redirectURI: string;
  permissions: Record<string, string>;
  defaultScope: string;
  password: string;
  sessionPassword: string;
}

type EditorSession = { user: "editor" };
type Grant = { redirectURI: string; challenge: string; scope: string };
type Consent = Grant & { sessionId: string; state: string | null };

function registerCallback(redirectURI: string, issuer: string) {
  const registered = URL.parse(redirectURI);
  const loopback =
    registered?.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(registered.hostname);
  if (
    !registered ||
    (!loopback && registered.protocol !== "https:") ||
    registered.username ||
    registered.password ||
    redirectURI.includes("#") ||
    registered.href !== redirectURI
  )
    throw new Error(
      "Set OAUTH_REDIRECT_URI to an exact HTTPS callback or an HTTP loopback IP callback without a fragment.",
    );

  // Cookies are scoped to a host, not a port. The client must never receive the editor session.
  if (registered.hostname === new URL(issuer).hostname)
    throw new Error("Use a different host for OAUTH_REDIRECT_URI than for EDITOR_ORIGIN.");

  if (!loopback) return (value: string) => value === redirectURI;

  // Native apps choose an available port. Everything else must match exactly (RFC 8252).
  return (value: string) => {
    const url = URL.parse(value);
    if (!url || url.href !== value) return false;
    url.port = registered.port;
    return url.href === redirectURI;
  };
}

// One public client and one process. A restart discards pending grants and rotates the key.
export async function installOAuth(app: H3, options: OAuthOptions) {
  const { issuer, resource, clientId, redirectURI, permissions, password, sessionPassword } =
    options;
  const matchesCallback = registerCallback(redirectURI, issuer);
  const { privateKey, publicKey } = await generateJWK("ES256");
  const consents = singleUse<Consent>(300);
  const codes = singleUse<Grant>(60);
  const session: SessionConfig = {
    name: "__Host-editor",
    password: sessionPassword,
    maxAge: 15 * 60,
    sessionHeader: false,
    cookie: { sameSite: "lax" },
  };

  app.get("/.well-known/oauth-authorization-server", () => ({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    jwks_uri: `${issuer}/oauth/jwks`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
    scopes_supported: Object.keys(permissions),
  }));
  app.get("/oauth/jwks", () => ({ keys: [publicKey] }));

  async function login(event: H3Event) {
    await requireBasicAuth(event, { username: "editor", password });
    await clearSession(event, session);
    return updateSession<EditorSession>(event, session, { user: "editor" });
  }

  app.post("/login", async (event) => {
    await login(event);
    return noContent();
  });
  app.post("/logout", async (event) => {
    await clearSession(event, session);
    return noContent();
  });

  app.get("/oauth/authorize", async (event) => {
    const params = event.url.searchParams;
    const callback = params.get("redirect_uri");
    if (
      duplicates(params) ||
      params.get("client_id") !== clientId ||
      !callback ||
      !matchesCallback(callback)
    )
      return failure("invalid_request");

    const state = params.get("state");
    const deny = (error: string) => reply(callback, state, { error });
    if (params.get("response_type") !== "code") return deny("unsupported_response_type");
    if (params.get("resource") !== resource) return deny("invalid_target");
    const challenge = params.get("code_challenge");
    if (
      params.get("code_challenge_method") !== "S256" ||
      !challenge ||
      !/^[\w-]{43}$/.test(challenge)
    )
      return deny("invalid_request");

    const scope = params.get("scope") ?? options.defaultScope;
    const scopes = scope.split(" ");
    if (!scopes.every((key) => Object.hasOwn(permissions, key))) return deny("invalid_scope");

    let editor = await getSession<EditorSession>(event, session);
    if (editor.data.user !== "editor") editor = await login(event);
    const consent = consents.issue({
      sessionId: editor.id,
      redirectURI: callback,
      challenge,
      scope,
      state,
    });
    event.res.headers.set(
      "content-security-policy",
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    return html`<!doctype html>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>Draft access</title>
        </head>
        <body>
          <main>
            <h1>Allow ${clientId} to access your drafts?</h1>
            <p>Signed in as editor. For 5 minutes, this client will be able to:</p>
            <p>${scopes.map((key) => permissions[key]).join(" ")}</p>
            <p>
              Only allow access if you started this request. Return to <code>${callback}</code>.
            </p>
            <form method="post" action="/oauth/authorize">
              <input type="hidden" name="consent" value="${consent}" />
              <button name="decision" value="deny">Deny access</button>
              <button name="decision" value="allow">Allow access</button>
            </form>
          </main>
        </body>
      </html>`;
  });

  app.post("/oauth/authorize", async (event) => {
    if (event.req.headers.get("origin") !== issuer) throw HTTPError.status(403, "Forbidden");
    const params = await form(event);
    const decision = params?.get("decision");
    if (!params || (decision !== "allow" && decision !== "deny")) return failure("invalid_request");
    const editor = await getSession<EditorSession>(event, session);
    const consent = consents.take(params.get("consent"));
    if (!consent || editor.data.user !== "editor" || editor.id !== consent.sessionId)
      return failure("invalid_request");

    const { redirectURI, state, scope, challenge } = consent;
    if (decision === "deny") return reply(redirectURI, state, { error: "access_denied" });
    const code = codes.issue({ redirectURI, scope, challenge });
    return reply(redirectURI, state, { code });
  });

  app.post("/oauth/token", async (event) => {
    event.res.headers.set("pragma", "no-cache");
    const params = await form(event);
    if (!params) return failure("invalid_request");
    if (params.get("grant_type") !== "authorization_code") return failure("unsupported_grant_type");
    if (
      params.get("client_id") !== clientId ||
      params.has("client_secret") ||
      event.req.headers.has("authorization")
    )
      return failure("invalid_client");
    if (params.get("resource") !== resource) return failure("invalid_target");

    const verifier = params.get("code_verifier");
    const grant = codes.take(params.get("code"));
    if (
      !grant ||
      !verifier ||
      !/^[\w.~-]{43,128}$/.test(verifier) ||
      createHash("sha256").update(verifier).digest("base64url") !== grant.challenge ||
      (params.has("redirect_uri") && params.get("redirect_uri") !== grant.redirectURI)
    )
      return failure("invalid_grant");

    const expiresIn = 300;
    const token = await sign(
      {
        iss: issuer,
        sub: "editor",
        aud: resource,
        client_id: clientId,
        scope: grant.scope,
        jti: crypto.randomUUID(),
      },
      privateKey,
      { protectedHeader: { typ: "at+jwt" }, expiresIn },
    );
    return { access_token: token, token_type: "Bearer", scope: grant.scope, expires_in: expiresIn };
  });

  return publicKey;

  function reply(
    callback: string,
    state: string | null,
    result: { code: string } | { error: string },
  ) {
    const url = new URL(callback);
    if (state !== null) url.searchParams.set("state", state);
    url.searchParams.set("iss", issuer);
    for (const [name, value] of Object.entries(result)) url.searchParams.set(name, value);
    return redirect(url.href, 303);
  }
}

async function form(event: H3Event) {
  if (
    event.req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "application/x-www-form-urlencoded"
  )
    return;
  assertBodySize(event, 8192);
  const params = new URLSearchParams(await event.req.text());
  if (!duplicates(params)) return params;
}

function duplicates(params: URLSearchParams) {
  return new Set(params.keys()).size !== params.size;
}

function failure(error: string) {
  return Response.json(
    { error },
    { status: 400, headers: { "cache-control": "no-store", "pragma": "no-cache" } },
  );
}

function singleUse<T>(seconds: number) {
  const pending = new Map<string, { value: T; expires: number }>();
  return {
    issue(value: T) {
      const key = randomBytes(32).toString("base64url");
      pending.set(key, { value, expires: Date.now() + seconds * 1000 });
      setTimeout(() => pending.delete(key), seconds * 1000).unref();
      return key;
    },
    take(key: string | null) {
      if (!key) return;
      const entry = pending.get(key);
      pending.delete(key);
      if (entry && entry.expires > Date.now()) return entry.value;
    },
  };
}
