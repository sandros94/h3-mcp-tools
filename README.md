# h3-mcp-tools

Serve [Model Context Protocol (MCP)](https://modelcontextprotocol.io/specification/2026-07-28) tools, resources and prompts from an h3 route. Use the same definitions from your server code or let Nitro and Nuxt discover them from files.

This server speaks **MCP `2026-07-28` over stateless Streamable HTTP**. Choose a client that supports this revision. It can discover the server with `server/discover` or call a method directly. A client that starts with `initialize` needs a different protocol version.

## Installation

Use h3 2.1.2 or newer in the 2.x series. The first example uses Zod 4. You can use other [Standard Schema](https://standardschema.dev/) validators.

```sh
pnpm add h3@^2.1.2 h3-mcp-tools zod@^4
```

This README describes the development branch. Until it ships, [run the playgrounds from this checkout](playgrounds/README.md) instead of installing the current registry release.

## Your first MCP server

A _tool_ is an operation a client can call by name. Save this as `server.mjs`:

```js
import { H3, serve } from "h3";
import { defineMCPHandler, defineTool } from "h3-mcp-tools";
import { z } from "zod";

const wordCount = defineTool({
  description: "Count the words in a draft.",
  validate: { input: z.object({ text: z.string().trim().min(1) }) },
  handler: ({ arguments: { text } }) => ({ words: text.split(/\s+/).length }),
});

const app = new H3();
app.all(
  "/mcp",
  defineMCPHandler({
    serverInfo: { name: "drafts", version: "1" },
    tools: { wordCount },
  }),
);
serve(app, { hostname: "127.0.0.1", port: 3000 });
```

Run `node server.mjs`. Connect your MCP client to `http://127.0.0.1:3000/mcp` and ask it to count the words in “A draft in five words”. To try the same call without a client:

```sh
curl http://127.0.0.1:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' \
  -H 'Mcp-Name: wordCount' \
  -d '{
    "jsonrpc": "2.0", "id": 1, "method": "tools/call",
    "params": {
      "name": "wordCount", "arguments": { "text": "A draft in five words" },
      "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {}
      }
    }
  }'
```

Look for `result.structuredContent.words` equal to `5`. The HTTP headers repeat values from the body so intermediaries and the server agree on what was called. An MCP client normally supplies them for you.

Set `serverInfo` to identify your application in each result's `_meta`. MCP recommends including it. If you omit it, the server sends no identity by default. It never substitutes the library name or version.

No browser origin is trusted by default. If a browser sends `Origin`, [allow its exact origin](#deployment-and-security) before testing from that page.

`defineMCPHandler(options)` returns an h3 handler with `handler.fetch(request)`. For a server you can extend or call locally, use `defineMCP(options)` and mount `server.endpoint` instead. The examples below are independent.

## Tools and validation

The registration key is the public name. `tools/list` describes the arguments. `tools/call` validates them before invoking `handler(call, event)`. The second argument is the h3 event.

```ts
import { defineMCP, defineTool, text, toolResult } from "h3-mcp-tools";
import { z } from "zod";

const readingTime = defineTool({
  validate: {
    input: z.object({ words: z.int().positive(), wordsPerMinute: z.int().positive().default(200) }),
    output: z.object({ minutes: z.int().positive() }),
  },
  handler({ arguments: { words, wordsPerMinute } }) {
    const minutes = Math.ceil(words / wordsPerMinute);
    return toolResult({ structuredContent: { minutes }, content: [text(`${minutes} min`)] });
  },
});

const server = defineMCP({ tools: { readingTime } });
const result = await server.callTool("readingTime", { words: 450 });
// The handler receives wordsPerMinute: 200. The result contains { minutes: 3 } and “3 min”.
```

- Return data directly for `structuredContent` and a JSON text representation. Without an output schema, a string becomes a text block and `undefined` produces no blocks.
- Return `toolResult({ structuredContent, content })` to choose the blocks. For blocks alone, use `toolResult({ content })`. An output validator still receives `undefined` if you omit the value.
- Omit `validate.input` for tools with no arguments. Extra arguments then fail. `validate.output` checks the final successful value once, after middleware. Its output is what clients receive.

Content blocks in tool results and prompt messages must be plain JSON-compatible data. For example, return `text(message)` or `{ type: "text", text: message }`. The server checks MCP fields before serialization. A field defined only by a class getter can pass that check but disappear from the JSON the client receives.

### Describe a schema explicitly

If the validator implements Standard JSON Schema, the server converts it to JSON Schema 2020-12. For a validator without a converter or a transformation the converter cannot describe, supply `{ schema, jsonSchema }`:

```ts
import { defineTool } from "h3-mcp-tools";
import { z } from "zod";

export const isPublished = defineTool({
  validate: {
    input: z.object({ state: z.enum(["draft", "published"]) }),
    output: {
      schema: z.enum(["yes", "no"]).transform((value) => value === "yes"),
      jsonSchema: { type: "boolean" },
    },
  },
  handler: ({ arguments: { state } }) => (state === "published" ? "yes" : "no"),
});
```

The handler returns a string. Clients receive a boolean. `jsonSchema` replaces conversion, not validation or TypeScript inference. Keep it consistent with the raw input or final output. The server does not validate values a second time against the document.

Inputs need an object document. An output validator without a converter can run without an advertised `outputSchema`. A converter that throws fails preparation. Call `server.freeze()` at startup to catch invalid documents before the first request.

To mirror a routing field into an HTTP header, annotate the input property with `"x-mcp-header": "Region"`. The server compares `Mcp-Param-Region` with the original argument before defaults and transforms. Use only a string, boolean or safe integer reachable through `properties`. Never mirror a secret.

## Resources and templates

A _resource_ is content a client reads by URI. Register a fixed URI for a guide or a template for a collection. The server lists concrete resources and templates separately.

```ts
import { defineMCP, resourceNotFound } from "h3-mcp-tools";

const drafts = new Map([["42", "The first chapter"]]);
const server = defineMCP({ resourceBaseURI: "repo://editor/" })
  .resource("guide", {
    name: "Guide",
    handler: ({ uri }) => [{ uri, text: "Choose a draft by ID." }],
  })
  .resourceTemplate("drafts/:id", {
    name: "Draft",
    handler({ uri, params }) {
      const text = drafts.get(params.id);
      if (text === undefined) return resourceNotFound();
      return [{ uri, text, mimeType: "text/plain" }];
    },
  });

await server.readResource("repo://editor/drafts/42");
```

`return resourceNotFound()` reports the same `-32602` error as an unmatched URI. The server includes the requested URI in `error.data.uri`. An empty string or `[]` is a successful read, not a missing resource. For binary content, supply a Base64 `blob` instead of `text`.

- `drafts/:id` and `drafts/{id}` both advertise `repo://editor/drafts/{id}`. Literal registrations infer parameter names. Use `defineResource()` and `defineResourceTemplate()` for reusable definitions.
- Absolute URIs stand alone. Relative references use the definition's `baseURI` or the nearest server's `resourceBaseURI`. End a directory base with `/` to keep its last segment.
- Exact URIs win over templates. Narrower templates win over broader ones. Equivalent patterns keep the first registration. Ambiguous partial overlaps fail preparation.
- Use simple variables, including `files/{name}.json` and `search?term={term}`. Captures decode once. Empty values, `.` and `..`, slashes, backslashes and NUL are not valid captures. Still enforce access and path containment in your storage layer.

## Prompts and completion

A _prompt_ gives a client reusable messages. Arguments are strings. Declare required fields and optionally suggest values as the user types.

```ts
import { defineMCP, definePrompt, promptMessage } from "h3-mcp-tools";

const revise = definePrompt({
  arguments: { tone: { required: true } },
  complete({ argument }) {
    return { values: ["formal", "friendly"].filter((tone) => tone.startsWith(argument.value)) };
  },
  handler: ({ arguments: { tone } }) => [
    promptMessage("user", `Revise the draft in a ${tone} tone.`),
  ],
});

const server = defineMCP({ prompts: { revise } });
await server.getPrompt("revise", { tone: "friendly" });
```

`complete(call, event)` also works on resource templates. Return at most 100 strings. `call.context?.arguments` can be incomplete. Check access before suggesting private values. Completion does not run the read or prompt handler.

## Nitro and Nuxt

For one route, default-export `defineMCPHandler(...)` from `server/routes/mcp.ts`. For file discovery, install **one** of the following modules instead.

### Nitro 3

In `nitro.config.ts`, import the module so TypeScript sees the `mcp` configuration:

```ts
import mcp from "h3-mcp-tools/nitro";
import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: "./server",
  modules: [mcp],
  mcp: { resourceBaseURI: "repo://editor/" },
});
```

### Nuxt 4.7 and 5

Add Nitro 3 to the application's dependencies. In `nuxt.config.ts`, register the Nuxt module. It installs the Nitro module and shares one endpoint across the app and its layers.

```ts
export default defineNuxtConfig({
  modules: ["h3-mcp-tools/nuxt"],
  mcp: { resourceBaseURI: "repo://editor/" },
});
```

Nuxt auto-imports these names in server code:

- Definitions: `defineMCPConfig`, `defineMCPPlugin`, `defineTool`, `definePrompt`, `defineResource`, `defineResourceTemplate`.
- Results and interaction: `toolResult`, `toolSuccess`, `toolFailure`, `promptMessage`, `withProgress`, `inputRequired`.

Set `mcp.autoImports` to `false` or a list such as `["defineTool", "toolResult"]`. `nitro.imports: false` disables server imports independently. Import other helpers such as `resourceNotFound` explicitly. The extension factories come from `h3-mcp-tools/exts`.

If you use `h3-route-tools/nuxt` for HTTP endpoints, register it separately. Its fetch types and OpenAPI document exclude the MCP endpoint.

### File discovery

Both modules serve `/mcp` by default. Default-export one definition per file. For example, `server/mcp/tools/status.ts` registers `status`:

```ts
import { defineTool } from "h3-mcp-tools";

export default defineTool({ handler: () => ({ status: "online" }) });
```

| Under `server/mcp/`        | Default export                | Registration with the base above |
| -------------------------- | ----------------------------- | -------------------------------- |
| `tools/drafts/find.ts`     | `defineTool(...)`             | `drafts.find`                    |
| `prompts/revise.ts`        | `definePrompt(...)`           | `revise`                         |
| `resources/guide.ts`       | `defineResource(...)`         | `repo://editor/guide`            |
| `resources/drafts/[id].ts` | `defineResourceTemplate(...)` | `repo://editor/drafts/{id}`      |
| `plugins/review.ts`        | An `MCPPlugin`                | `server.register(plugin)`        |

A tool or prompt `name` replaces the whole file-derived name. A resource `uri` replaces its filename. In a file override, use braces for variables, for example `uri: "repo://editor/drafts?id={id}"`. Nitro treats `:id` in a `uri` override as literal text. The `:id` shorthand works with `server.resourceTemplate(path, definition)`.

Neither override creates an alias. An explicit registration key in code takes precedence. The server's `base` still prefixes tool and prompt names.

### Build and runtime configuration

`mcp.route` changes the literal HTTP path. `mcp.dir` changes the subdirectory under each server root. For example, `dir: "ai/context"` scans `server/ai/context/` without changing `/mcp`.

Set static defaults in `mcp`: `serverInfo`, `instructions`, `pageSize`, `base`, `resourceBaseURI`, `allowedHosts` and serializable `origin` settings. Nitro bundles them at build time. For runtime values, callbacks or plugins, use `server/mcp/index.ts`:

```ts
import { defineMCPConfig } from "h3-mcp-tools/nitro";

const origin = process.env.EDITOR_ORIGIN;
export default defineMCPConfig({
  origin: { allow: origin ? [origin] : [] },
});
```

The first `index.ts` in scan order supplies runtime options. Each field replaces its static default, including the whole `origin` object. The server installs `plugins` from this file in array order, then discovered plugins in scan order, sorted by path within each root. Register each plugin once.

## Progress and elicitation

Use _progress_ when the client can wait for the result on the current request. Return `withProgress(run)` so work starts only if middleware selects it.

```ts
import { defineTool, withProgress } from "h3-mcp-tools";
import { z } from "zod";

export const countDrafts = defineTool({
  validate: { input: z.object({ drafts: z.array(z.string()).min(1) }) },
  handler({ arguments: { drafts }, signal }) {
    return withProgress(async (progress) => {
      let words = 0;
      for (const [index, draft] of drafts.entries()) {
        signal.throwIfAborted();
        words += draft.match(/\S+/g)?.length ?? 0;
        await progress?.({ progress: index + 1, total: drafts.length });
      }
      return { words };
    });
  },
});
```

Use a string or a JavaScript safe integer for `_meta.progressToken`. The server rejects unsafe numeric tokens with `-32602` rather than sending progress under a rounded token.

Without a progress token or native `onProgress` listener, `progress` is `undefined` and the work still runs. Await each update and increase the value. The first notification opens a server-sent events (SSE) stream and commits HTTP 200. The final reply closes it. Check authorization and decide whether to request input **before** returning `withProgress()`.

Use _elicitation_ when a person needs to answer a question first. `inputRequired(...)` ends this invocation. The client retries the original call with the answers.

```ts
import {
  defineTool,
  elicitForm,
  inputRequired,
  MCPToolError,
  supportsElicitation,
} from "h3-mcp-tools";

export const chooseTone = defineTool({
  handler({ clientCapabilities, inputResponses }) {
    const answer = inputResponses?.tone;
    if (!answer && supportsElicitation(clientCapabilities, "form")) {
      const tone = elicitForm({
        message: "Which tone should the revision use?",
        properties: { style: { type: "string", enum: ["formal", "friendly"] } },
        required: ["style"],
      });
      return inputRequired({ inputRequests: { tone } });
    }
    const style = answer?.content?.style;
    if (style !== "formal" && style !== "friendly") return new MCPToolError("No tone selected.");
    return { style };
  },
});
```

Validate answers on every retry. A client can supply `inputResponses` or `requestState` without a prior call. Bind consequential state to the user and protect it against tampering. Never collect secrets in a form. For a separate verification step, check URL support with `supportsElicitation(clientCapabilities, "url")` and use `elicitURL({ message, url })`. Verify completion yourself. An `accept` response alone proves nothing about that step.

## Errors and diagnostics

| Situation                                                          | What to do                                                   | What the client receives                                         |
| ------------------------------------------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------- |
| The tool cannot complete the job                                   | Return or throw `new MCPToolError(message)`                  | A completed result with `isError: true` and a public text block  |
| A resource does not exist                                          | Return `resourceNotFound()`                                  | JSON-RPC `-32602` with `data.uri`                                |
| The request itself must fail                                       | Throw `new MCPRequestError(code, message, { data, status })` | A JSON-RPC error with the chosen public fields and HTTP status   |
| A handler throws an unexpected exception or returns invalid output | Let the exception propagate                                  | Generic `-32603` over HTTP. Native callers receive the exception |

Argument validation issues produce a tool failure. An unknown tool is a request error. HTTP status alone does not distinguish success from failure. Read `error` on the envelope, then `resultType` and `isError` on a result.

Use `onError(failure, event)` for private HTTP dispatch diagnostics, not to change replies. Log only the fields you need, such as `failure.source` and `failure.kind`. Keep secrets out of public messages, `data`, progress and logs. A tool failure is a result, not a dispatch exception.

## Authentication and authorization

Your app verifies credentials and authorizes each operation. `Origin`, `Host`, the client name and capability declarations do not authenticate anyone. A listing filter changes what a client sees, not what it can call.

For sign-in on demand, keep the tool discoverable. Check authorization in its middleware before touching private data. This example takes a verifier from the host application:

```ts
import type { H3Event } from "h3";
import { defineTool, MCPRequestError } from "h3-mcp-tools";

export function privateProfile(authorized: (event: H3Event) => Promise<boolean>) {
  return defineTool({
    middleware: [
      async (_, event) => {
        if (await authorized(event)) return;
        event.res.errHeaders.set(
          "WWW-Authenticate",
          'Bearer resource_metadata="https://editor.example/.well-known/oauth-protected-resource/mcp"',
        );
        throw new MCPRequestError(401, "Sign in to read your profile", { status: 401 });
      },
    ],
    handler: () => "Signed in",
  });
}
```

Use HTTP 401 for missing or invalid credentials and 403 for insufficient permission. Stage challenge headers on `event.res.errHeaders` before streaming. Whether the client prompts and retries depends on the client. See [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) and the [editor's OAuth flow](playgrounds/README.md#editor).

## Middleware and native calls

```text
HTTP → Host and Origin → JSON-RPC and routing headers → useProtocol → method
Native call ──────────────────────────────────────────────────────→ operation
Tool operation → input validation → server middleware → tool middleware → handler
               → selected work → successful output validation → result
```

`server.useProtocol((call, event, next) => …)` wraps registered HTTP methods, including discovery, lists and extension methods. To reject a request before reading the body, use h3 middleware.

`server.use((call, event, next) => …)` wraps tool calls, prompt expansion and resource reads, including native calls. Treat the call as read-only. The handler receives the same validated arguments, including any values produced by schema transforms. Check completion, subscription and extension access separately.

Both server hooks let you observe or reject a call. Return nothing to continue or throw `MCPRequestError` to reject it. `await next()` gives you a snapshot. Returning that snapshot passes through the original result. Changing the snapshot has no effect, and returning a different result fails the call. Repeated calls to `next()` share one promise.

`useProtocol` sees a copy of the checked request data and the JSON method result. The event and abort signal stay live. `use` sees the selection before deferred work and output validation. It gets `undefined` if the raw value can't be cloned. To supply cached data or recover from a handler failure, use the `middleware` array on the individual tool, prompt or resource. A replacement must match that operation's contract. With `validate.output`, return the schema's input, not its transformed output. The server validates the selected success once. Replacing a result doesn't cancel work already started with `next()`.

Call `server.callTool(name, args, options)`, `server.getPrompt(name, args, options)` or `server.readResource(uri, options)` locally. Pass an existing `event` to reuse its identity and context without consuming the request body. Options also accept `signal`, `clientCapabilities`, `inputResponses`, `requestState` and `onProgress` for tool work. Native calls do not run HTTP or protocol middleware and do not retry an input request for you.

## Composition and plugins

```ts
import { defineMCP, defineMCPPlugin, defineTool } from "h3-mcp-tools";

const status = defineMCPPlugin((host, label: string) =>
  host.tool("status", defineTool({ handler: () => label })),
);
const drafts = defineMCP().register(status("Ready"));
const server = defineMCP().mount("drafts", drafts);
await server.callTool("drafts.status", {});
```

Keep the return value of each registration and use literal names for TypeScript inference. If you register a name typed as `string`, TypeScript can treat it as the first registration for every name and infer the wrong result for a later `callTool()`.

A plugin extends and returns its host. Mount a child to isolate its middleware and listing filters. A mount takes a snapshot. Later changes to the child do not affect the parent. The first ordinary registration for a name wins. Registration closes at `freeze()` or first use.

Filter discovery with `listTools`, `listPrompts`, `listResources` and `listResourceTemplates`. Parents filter first. Pagination follows filtering and defaults to 100 entries per page.

For change notifications, configure `subscriptions` with supported flags and `listen(call, event)`. Authorize the request and register the listener **before returning the async iterable**. The server awaits setup, acknowledges the subscription, then starts reading changes. An `async *listen()` generator runs its body only after acknowledgment. If setup can fail or needs to await registration, use `async listen()` and return the prepared source instead.

Each `subscriptions/listen` request has its own stream and filter. Yield only authorized changes and stop on `call.signal`.

## Built-in extensions: Skills and Tasks

Import `skills`, `task` and `tasks` from `h3-mcp-tools/exts`. Install extensions on the server that owns the endpoint, not on a mounted child.

```ts
import type { H3Event } from "h3";
import { defineMCP, defineTool } from "h3-mcp-tools";
import { skills, task, tasks } from "h3-mcp-tools/exts";
import type { MCPTask, MCPTasksOptions } from "h3-mcp-tools/exts";

export function reports(backend: MCPTasksOptions, enqueue: (event: H3Event) => Promise<MCPTask>) {
  return defineMCP()
    .register(
      skills({
        "review-report": { description: "Review a report", body: "Check the totals by currency." },
      }),
    )
    .register(tasks(backend))
    .tool("report", defineTool({ handler: (_, event) => task(() => enqueue(event)) }));
}
```

[Skills](https://modelcontextprotocol.io/extensions/skills/overview) serves single-file Markdown skills. Clients use `skills/list` or `skills/get` for the manifest, size and digest, then `resources/read` for `skill://review-report/SKILL.md`. An existing resource at that URI prevents installation.

[Tasks](https://modelcontextprotocol.io/extensions/tasks/overview) lets work continue after the HTTP response. The client advertises `io.modelcontextprotocol/tasks` on each request. `task(create)` runs `create` only after negotiation and middleware selection. Without support, the request fails with `-32021` before enqueueing.

The application owns scheduling, persistence, execution, expiry and authorization. Generate unpredictable task IDs. Resolve `create` only when `get` can find the task. Check ownership on **every** task method, including cancellation.

- `get({ taskId, signal }, event)` returns the task or `undefined`. A `completed` task has a `result`, even for a tool failure. Reserve `failed` for a JSON-RPC `error`.
- `update({ taskId, signal, inputResponses }, event)` handles answers to outstanding `inputRequests` on an `input_required` task. Validate the answers. Keep each request key stable across polls and never reuse it within the task. Ignore unknown or already answered keys.
- `cancel({ taskId, signal }, event)` requests cancellation. A mutation can return `false` for an unknown task. Prevent a late worker result from overwriting cancellation.

Validate the final output before saving it. `toolSuccess(data, content?)` and `toolFailure(message)` build plain results suitable for storage. `get` can also supply a live `toolResult(...)` or `MCPToolError` as the completed result. Do not serialize those live values. In an ordinary tool handler, plain objects are application data, even if created with `toolSuccess` or `toolFailure`.

See the [scheduled Nitro sales reports](playgrounds/README.md#nitro-sales) and the [Nuxt noticeboard with human approval](playgrounds/README.md#nuxt-noticeboard).

## Writing third-party extensions

Use a tool for an ordinary operation. Add a protocol method only when clients understand that method. Choose an extension identifier under a reverse-domain prefix you control.

```ts
import { defineMCPPlugin, MCPRequestError, requireClientExtension } from "h3-mcp-tools";

const id = "com.example/reviews";
export const reviews = defineMCPPlugin((host, history: ReadonlyMap<string, string>) =>
  host.extension(id, {
    settings: { history: true },
    methods: {
      "reviews/get": {
        nameParam: "reviewId",
        handler({ clientCapabilities, params }) {
          requireClientExtension(clientCapabilities, id);
          const state = typeof params.reviewId === "string" && history.get(params.reviewId);
          if (!state) throw new MCPRequestError(-32602, "Unknown review");
          return { resultType: "complete", state };
        },
      },
    },
  }),
);
```

Register with `server.register(reviews(history))`. Only `settings` appears under `capabilities.extensions[id]`. Keep credentials in the closure. Duplicate IDs, duplicate methods and overrides of core methods fail registration.

`nameParam` requires `Mcp-Name` to mirror that string parameter. `handler(call, event)` receives raw parameters after envelope and routing checks. Validate method-specific fields yourself. `call.page(entries)` paginates filtered entries. `await call.notify(method, params)` opens SSE on the first notification.

A tool can return `extensionResult(id, run)` to produce a distinct `resultType` after both sides opt in. Reserve `complete` and `input_required` for the core protocol and `task` for the Tasks extension. Publish plugins with `h3-mcp-tools` as a peer dependency so the host and plugin share the same result and error constructors.

## Deployment and security

**Check the destination and the browser separately.** `allowedHosts` restricts which server addresses the deployment serves. `origin` restricts which pages can send a request. Neither configures CORS or replaces authentication.

```ts
import { defineMCP } from "h3-mcp-tools";

export const server = defineMCP({
  allowedHosts: ["api.example.com", "localhost:3000"],
  origin: { allow: ["https://dashboard.example.com"], allowMissing: true },
});
```

| Setting                  | Default        | Effect                                                                                                                                               |
| ------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowedHosts`           | Unset          | No destination restriction in the library. If set, match `event.url.host` exactly, including non-default ports. An empty list denies all.            |
| `origin.allow`           | `[]`           | Reject every supplied origin, even one matching the request URL, unless explicitly trusted. Use serialized HTTP(S) origins without a trailing slash. |
| `origin.allowMissing`    | `true`         | Allow ordinary server-to-server clients that omit `Origin`. Set `false` to require the header. The literal `null` is not a missing header.           |
| `origin.validate(value)` | Unset          | A synchronous runtime predicate can accept additional valid HTTP(S) origins after a list miss.                                                       |
| `origin: false`          | Off by default | Skip the origin policy only. Configured host checks still run. Use only behind equivalent validation.                                                |

[Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) requires validating supplied origins and returning HTTP 403 for invalid ones. Disabling validation without equivalent protection upstream violates that requirement. Do not derive trusted origins from incoming headers.

Bind local servers to loopback. In production, use HTTPS and restrict hosts at the edge or in the application. Configure h3 to trust only proxies that overwrite forwarded headers. Limit request sizes and rates before dispatch. Allow streaming through the proxy without buffering. Keep credentials, private arguments and task IDs out of logs.

## Specification coverage and limitations

- One JSON-RPC request per POST. JSON or request-scoped SSE replies. No batches, legacy initialization, MCP sessions, standalone GET streams or stream resumption. Unsupported client notifications receive HTTP 400.
- Tools, prompts, resource reads, completion, subscriptions, progress and multi-round elicitation. No deprecated sampling or roots. [Five expected conformance failures](test/core/conformance/deprecated.yaml) track those exclusions.
- Resource matching implements a reversible subset of URI templates, not general RFC 6570 expansion. JSON Schema references must resolve locally. Embedded schema resources are unsupported.
- Use a string or a JavaScript safe integer for the request `id`. The server rejects unsafe numeric IDs before dispatch with `-32600` (Invalid Request) and omits the response `id`. JSON parsing can round distinct numbers to the same value. Send `"9007199254740993"` as a string to preserve it exactly.
- Skills are single-file and limited to 16 MiB including frontmatter. Tasks use client polling, not push. Authentication providers, task workers and storage belong to the application.
- The framework fixtures cover Nitro 3, Nuxt 4.7 and Nuxt 5 alpha. The [runtime suite](test/core/runtime/suite.mjs) exercises the built Fetch handler on Node, Bun, Deno and workerd, not the Node-specific playground databases.

From a checkout, run `pnpm install`, `pnpm dev:prepare`, `pnpm lint`, `pnpm typecheck`, `pnpm build` and `pnpm test`. Use `pnpm test:conformance` for the official server suite and `pnpm test:runtimes` for the runtime checks. Install Bun and Deno separately for the latter.

## Credits and license

Inspired by the [official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) and Paolo Ricciuti's [tmcp](https://github.com/paoloricciuti/tmcp). [MIT license](LICENSE).
