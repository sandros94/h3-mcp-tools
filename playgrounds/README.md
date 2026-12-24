# MCP playgrounds

Each app serves stateless MCP `2026-07-28` at `/mcp`. From the workspace root, run `pnpm install --frozen-lockfile` and `pnpm dev:prepare` for development. Run `pnpm build` instead of `pnpm dev:prepare` for deployment.

| Application                                         | Development                                | Production                                                                                     |
| --------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| [Reading time](h3-reading-time/src/app.ts)          | `pnpm -C playgrounds/h3-reading-time dev`  | `pnpm -C playgrounds/h3-reading-time start`                                                    |
| [Conference](h3-conference/src/app.ts)              | `pnpm -C playgrounds/h3-conference dev`    | `pnpm -C playgrounds/h3-conference start`                                                      |
| [Editor](h3-editor/src/app.ts)                      | `pnpm -C playgrounds/h3-editor dev`        | `pnpm -C playgrounds/h3-editor start`                                                          |
| [Nitro sales](nitro-sales/nitro.config.ts)          | `pnpm -C playgrounds/nitro-sales dev`      | `pnpm -C playgrounds/nitro-sales build` then `pnpm -C playgrounds/nitro-sales start`           |
| [Nuxt noticeboard](nuxt-noticeboard/nuxt.config.ts) | `pnpm -C playgrounds/nuxt-noticeboard dev` | `pnpm -C playgrounds/nuxt-noticeboard build` then `pnpm -C playgrounds/nuxt-noticeboard start` |

For the three h3 apps, `dev` watches the app and reads its optional `.env` file. `start` reads the deployment environment. Both use `serve(app)`. Set `HOST` and `PORT` as needed. On Node, the default is port `3000` on all interfaces. Set `HOST=127.0.0.1` for local-only access.

The MCP endpoint accepts clients without an `Origin` header. It rejects supplied origins by default. The editor and noticeboard explicitly allow their configured browser origin. In deployment, serve over HTTPS and restrict accepted hosts. The apps do not trust forwarded headers by default. For the h3 apps behind a TLS-terminating proxy, set `trustProxy` in `serve(app, options)` to the addresses of trusted proxies that overwrite forwarded headers. This lets h3 see the public protocol and host.

## Reading time

`readingTime` estimates the number of minutes to read a draft. The Zod input schema requires `text` and defaults `wordsPerMinute` to 200. The app registers the tool directly with `defineMCPHandler()`.

## Conference

Replace [the program](h3-conference/data/program.json) with the conference title and talks. Give each talk a unique ID and a track slug such as `ai-ml`. Use lowercase letters and digits, with single hyphens between words. The slug identifies the track in both searches and resource URIs. Talks occupy one-hour slots starting on the hour in venue time.

[The program server](h3-conference/src/program.ts) exposes `program.search`, the `program.recommend` prompt and resources for browsing tracks. `GET /schedule?track=web` calls the same search tool natively. [The agenda tool](h3-conference/src/agenda.ts) takes talk IDs and returns a chronological itinerary. If talks overlap, it uses `inputRequired()` to ask which talk to keep in each time slot. The client retries with the user's choices. Clients without form support get a list of conflicts so they can revise the selection.

Clients that support [Skills](https://modelcontextprotocol.io/extensions/skills/overview) can load `plan-my-day` from `skill://plan-my-day/SKILL.md`. It guides the client through finding talks, resolving conflicts and presenting the itinerary. The tools also work without the skill.

## Nitro sales

The [sales tool](nitro-sales/server/mcp/tools/best-month.ts) queues a report in SQLite and returns a task ID. Every five seconds, a [scheduled Nitro task](nitro-sales/server/tasks/sales.ts) takes the oldest queued report and reads [the order ledger](nitro-sales/data/orders.ndjson) line by line. The [MCP Tasks plugin](nitro-sales/server/mcp/plugins/reports.ts) serves the saved results. Polling doesn't run the job.

1. Connect to `/mcp` with a client that supports [Tasks](https://modelcontextprotocol.io/extensions/tasks/overview). Include `extensions: { "io.modelcontextprotocol/tasks": {} }` in the client capabilities of every request. Include `elicitation: { form: {} }` to let the tool ask for a currency.
2. Call `sales.bestMonth` with `{ "year": 2026 }`. Save the `taskId` from the `working` response. Poll `tasks/get` with `{ "taskId": "<id>" }` at `pollIntervalMs`. For all `tasks/*` requests, set the `Mcp-Name` header to the task ID.
3. The sample ledger contains two currencies. When the status becomes `input_required`, send `tasks/update` with the user's choice:

```json
{
  "taskId": "<id>",
  "inputResponses": { "sales": { "action": "accept", "content": { "currency": "EUR" } } }
}
```

The next `tasks/get` returns `completed`. February leads with 12,700 euro cents from two orders. Without form support, call the tool with `{ "year": 2026, "currency": "USD" }` to get January's result directly from the task. Use `tasks/cancel` with the ID to cancel an unfinished report. A running scan may finish reading, but can't overwrite a cancellation.

Run one Node server. Deploy `.output/` and `data/` together and start `node .output/server/index.mjs` from their parent directory. Mount `.data/` on writable persistent storage. The next scheduled run retries interrupted scans. Reports waiting for input retain their totals across restarts. IDs expire 24 hours after creation.

Anyone who can reach the endpoint can request a report. A task ID grants access to that report, so keep IDs and `Mcp-Name` headers out of logs. Use the sample data on a trusted network. Before connecting private data, authenticate callers and check ownership on every task operation.

## Nuxt noticeboard

A client can propose a notice but can't publish it. The [Submit page](nuxt-noticeboard/app/pages/submit.vue) calls `/mcp` directly. The [review desk](nuxt-noticeboard/app/pages/desk.vue) and public board use typed HTTP routes from `h3-route-tools/nuxt`. Both modules run in the same Nuxt 5 alpha app.

1. Copy [`.env.example`](nuxt-noticeboard/.env.example) to `nuxt-noticeboard/.env`. Set `BOARD_OPERATOR_KEY` to the output of `openssl rand -hex 32`. Set `BOARD_ORIGIN` to the exact origin you open, without a trailing slash. Use `http://localhost:<port>` for development and HTTPS elsewhere.
2. Start the app and open `/desk`. Sign in with the operator key, name a client and choose **Authorize client**. Copy its key now. The server stores only a digest.
3. In a separate tab open `/submit`, enter the client key and send a notice. Leave this tab open to watch the task. Closing it stops polling, not the request.
4. Return to `/desk`. Publish the notice to `/` or decline it. Revoking a key cancels that client's pending requests. Use **Take down** to remove a published notice without changing its completed task.

The [browser client](nuxt-noticeboard/app/lib/reply.ts) reads either JSON or server-sent events from the same POST. It uses `eventsource-parser/stream` to skip notifications and read the matching reply. An immediate tool result needs no polling. A task ID starts a separate polling loop for human review. If you connect an MCP client, let it handle the response stream.

Other clients need [Tasks](https://modelcontextprotocol.io/extensions/tasks/overview) and the custom `X-Board-Key` header on each call. Call [`propose`](nuxt-noticeboard/server/mcp/tools/propose.ts) with `{ "title": "Repair café", "message": "Bring your bicycle to the workshop." }`. Poll `tasks/get` at `pollIntervalMs` or use `tasks/cancel` before review. Only the submitting key can access that task. The [Tasks plugin](nuxt-noticeboard/server/mcp/plugins/review.ts) never accepts approval from the client. A decline completes the task with `isError: true`.

Deploy `.output/` to one Node process. Provide both environment variables at runtime, persist `.data/` and keep keys and request bodies out of logs. Restrict hosts and rate-limit requests at the edge. Nitro must see the configured HTTPS origin. For direct TLS, set `NITRO_SSL_CERT` and `NITRO_SSL_KEY` to the PEM contents at runtime. If a proxy forwards plain HTTP to this build, `X-Forwarded-Proto: https` alone won't work. The board rejects the request with HTTP 403.

Operator cookies last 30 minutes at most and become invalid on restart. Client grants and requests survive restarts. Notices and tasks expire 24 hours after submission. The next submission deletes expired rows.

## Editor

Connect to `/mcp` without signing in. `whoami` returns `guest`. Both [draft tools](h3-editor/src/drafts.ts) are visible. Calling `drafts.list` requests permission to list filenames. `drafts.report` needs a separate permission to return word counts and filenames. With a progress token it reports each file as it finishes.

### Register a client

Use an MCP client that supports a pre-registered public client ID and authorization code with PKCE (`S256`). For development, copy [`.env.example`](h3-editor/.env.example) to `h3-editor/.env` and set:

- `EDITOR_ORIGIN`: the exact HTTPS origin without a trailing slash. For local development use `https://localhost:<port>` with `HOST=127.0.0.1` and the matching `PORT`. The HTTP loopback exception applies only to the client callback.
- `EDITOR_TLS_CERT` and `EDITOR_TLS_KEY`: paths to the PEM certificate and private key for that host. Use a certificate your browser and MCP client trust. The entry point serves HTTPS directly. If a proxy terminates TLS instead, call `createEditor(process.env)` from your own entry point and configure `serve()` to trust only that proxy.
- `OAUTH_CLIENT_ID`: the same public ID you configure in the client. No client secret.
- `OAUTH_REDIRECT_URI`: the client's HTTPS callback or an HTTP loopback IP callback such as `http://127.0.0.1/callback`. Match the client's path exactly. Only the port may vary for loopback IP callbacks. Use a different hostname from the editor because browsers share cookies across ports.
- `EDITOR_PASSWORD`: the password for the `editor` account. Enter it in the browser, not the MCP client.
- `SESSION_PASSWORD`: a separate random secret for h3 sessions. Generate it with `openssl rand -base64 32`.

### Request access

1. Call `drafts.list`. The [resource server](h3-editor/src/access.ts) responds with `401` and a `WWW-Authenticate` challenge pointing to `/.well-known/oauth-protected-resource/mcp`. If your client doesn't start sign-in automatically, use its login command.
2. In the browser, sign in as `editor` and review the requested permissions and callback. The [authorization server](h3-editor/src/oauth.ts) uses HTTP Basic to start a 15-minute h3 session. The cookie alone can't access drafts through `/mcp`.
3. Approve access. The client exchanges a single-use code for a 5-minute access token and can retry the call. A token with `drafts:list` alone gets `403` and `insufficient_scope` on `drafts.report`. Request both `drafts:list drafts:report` to use both tools.

This playground runs one process with one registered client. It keeps consent requests and codes in memory and generates a new signing key on startup. Restarting invalidates access tokens. `POST /logout` clears the browser session cookie, not tokens or cached Basic credentials. There are no refresh tokens. Keep `h3-editor/drafts/` read-only and use a dedicated authorization server for production.
