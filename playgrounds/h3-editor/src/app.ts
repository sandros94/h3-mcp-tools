import { fileURLToPath } from "node:url";

import { H3, HTTPError, onRequest, serve } from "h3";
import { defineMCP, defineTool } from "h3-mcp-tools";

import { createAccess } from "./access.ts";
import { draftsPlugin, permissions } from "./drafts.ts";
import { installOAuth } from "./oauth.ts";

export async function createEditor(env: NodeJS.ProcessEnv): Promise<H3> {
  const {
    EDITOR_ORIGIN: issuer,
    EDITOR_PASSWORD,
    SESSION_PASSWORD,
    OAUTH_CLIENT_ID: clientId,
    OAUTH_REDIRECT_URI: redirectURI,
  } = env;
  if (
    !issuer ||
    URL.parse(issuer)?.origin !== issuer ||
    !(
      issuer.startsWith("https://") ||
      /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(issuer)
    )
  )
    throw new Error(
      "Set EDITOR_ORIGIN to the public HTTPS origin without a trailing slash. HTTP is for loopback only.",
    );
  if (!EDITOR_PASSWORD) throw new Error("Set EDITOR_PASSWORD to the editor's login password.");
  if (!SESSION_PASSWORD || SESSION_PASSWORD.length < 32 || SESSION_PASSWORD === EDITOR_PASSWORD)
    throw new Error("Set SESSION_PASSWORD to a separate random secret of at least 32 characters.");
  if (!clientId || !redirectURI)
    throw new Error("Register a public client with OAUTH_CLIENT_ID and OAUTH_REDIRECT_URI.");

  const app = new H3();
  app.use(
    onRequest((event) => {
      // The MCP origin check covers /mcp, not the browser login and consent routes.
      const origin = event.req.headers.get("origin");
      if (event.url.origin !== issuer || (origin !== null && origin !== issuer))
        throw HTTPError.status(403, "Forbidden");
      for (const headers of [event.res.headers, event.res.errHeaders]) {
        headers.set("cache-control", "no-store");
        // Keep Origin on the consent POST without sending authorization parameters as Referer.
        headers.set("referrer-policy", "strict-origin");
      }
    }),
  );

  const client = {
    issuer,
    resource: `${issuer}/mcp`,
    clientId,
    defaultScope: "drafts:list" satisfies keyof typeof permissions,
  };
  const publicKey = await installOAuth(app, {
    ...client,
    redirectURI,
    permissions,
    password: EDITOR_PASSWORD,
    sessionPassword: SESSION_PASSWORD,
  });
  const access = createAccess(app, { ...client, publicKey });
  const mcp = defineMCP()
    .register(access.plugin)
    .tool("whoami", defineTool({ handler: (_call, event) => access.user(event) ?? "guest" }))
    .register(
      draftsPlugin({
        directory: fileURLToPath(new URL("../drafts/", import.meta.url)),
        requireScope: access.requireScope,
      }),
    );

  app.all("/mcp", mcp.endpoint);
  return app;
}

if (import.meta.main) {
  const app = await createEditor(process.env);
  serve(app);
}
