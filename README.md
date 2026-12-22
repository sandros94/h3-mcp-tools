# h3-mcp-tools

<!-- automd:badges bundlephobia style="flat" color="FFDC3B" -->

[![npm version](https://img.shields.io/npm/v/h3-mcp-tools?color=FFDC3B)](https://npmjs.com/package/h3-mcp-tools)
[![npm downloads](https://img.shields.io/npm/dm/h3-mcp-tools?color=FFDC3B)](https://npm.chart.dev/h3-mcp-tools)
[![bundle size](https://img.shields.io/bundlephobia/minzip/h3-mcp-tools?color=FFDC3B)](https://bundlephobia.com/package/h3-mcp-tools)

<!-- /automd -->

Serve [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28) over stateless Streamable HTTP with h3.

[Run the playgrounds](playgrounds/README.md) to try a single tool with Zod, a conference planner with Valibot and Skills, an editor with lazy OAuth authorization or a [Nitro sales report](playgrounds/README.md#nitro-sales) with persistent Tasks.

## Serve a route

Use `defineMCPHandler(options)` when you only need an h3 handler. For example, in a Nitro app with `serverDir: "./server"`, export it from `server/routes/mcp.ts` to serve `/mcp` without a module:

```ts
import { defineMCPHandler, defineTool } from "h3-mcp-tools";
import { z } from "zod";

export default defineMCPHandler({
  tools: {
    echo: defineTool({
      validate: { input: z.object({ text: z.string() }) },
      handler: ({ arguments: { text } }, event) => ({ text, path: event.url.pathname }),
    }),
  },
});
```

In an h3 app, register the handler with `app.all("/mcp", handler)`. You can also call `handler.fetch(request)` directly.

## Discover files with Nitro

Instead of writing a route, register `h3-mcp-tools/nitro` in `nitro.config.ts`. This example serves `/mcp` and looks for definitions in `server/mcp/`:

```ts
import mcp from "h3-mcp-tools/nitro";
import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: "./server",
  modules: [mcp],
  mcp: {
    serverInfo: { name: "tracker", version: "1" },
    resourceBaseURI: "repo://tracker/",
  },
});
```

You can also use `modules: ["h3-mcp-tools/nitro"]`. Set `mcp.route` to change the literal HTTP path. Set `mcp.dir` to change the directory under each Nitro server scan directory. For example, `dir: "ai/context"` scans `server/ai/context/` without changing `/mcp`.

Default-export one definition per file. No `index.ts` is required.

| File under `server/mcp/`   | Default export                | Registration                 |
| -------------------------- | ----------------------------- | ---------------------------- |
| `tools/issues/lookup.ts`   | `defineTool(...)`             | `issues.lookup`              |
| `prompts/summary.ts`       | `definePrompt(...)`           | `summary`                    |
| `resources/guide.ts`       | `defineResource(...)`         | `repo://tracker/guide`       |
| `resources/issues/[id].ts` | `defineResourceTemplate(...)` | `repo://tracker/issues/{id}` |
| `plugins/triage.ts`        | An `MCPPlugin`                | `server.register(plugin)`    |

A tool or prompt can set a nonempty `name` to replace the entire file-derived name. For example, `name: "findIssue"` in `tools/issues/lookup/index.ts` registers `findIssue` instead of `issues.lookup`. The server's `base` still applies. An explicit key in code, such as `server.tool("lookup", definition)`, wins over `name`. For resources, see [Resource templates](#resource-templates).

### Runtime configuration

Use the `mcp` key in `nitro.config.ts` for static defaults: `serverInfo`, `instructions`, `pageSize`, `base`, `resourceBaseURI` and a string or list of strings for `allowedOrigins`. Nitro bundles these values at build time.

For callbacks, regular expressions or plugins from other packages, default-export `defineMCPConfig()` from `server/mcp/index.ts`. It accepts `MCPOptions` plus `plugins`. Each field replaces its inline default.

```ts
import { skills } from "h3-mcp-tools/exts";
import { defineMCPConfig } from "h3-mcp-tools/nitro";

export default defineMCPConfig({
  plugins: [
    skills({
      triage: { description: "Triage issues", body: "Use issues.lookup to read the issue." },
    }),
  ],
});
```

Nitro uses the first `index.ts` in scan order. The server installs its `plugins` in array order, then registers files in scan directory order, sorted by path within each directory. It installs every default export under `plugins/` automatically. Register each plugin only once.

## Compose a server

Use `defineMCP(options)` to register definitions in stages, install plugins, mount another server or call tools locally. Keep the return value of each registration so TypeScript knows the names and arguments you can call.

```ts
import { defineMCP, defineTool } from "h3-mcp-tools";
import { z } from "zod";

const echo = defineTool({
  validate: { input: z.object({ text: z.string() }) },
  handler: ({ arguments: { text } }) => text,
});

const messages = defineMCP({ tools: { echo } });
export const server = defineMCP().mount("messages", messages);
export default server.endpoint;
```

`await server.callTool("messages.echo", { text: "hello" })` invokes the same tool locally without an HTTP request. A mount takes a snapshot of the child's registrations. Registration closes on the first request or native call, or when you call `server.freeze()`.

`defineMCPHandler(options)` returns `defineMCP(options).endpoint`. If you already have a server, use its `endpoint` to share its registrations. `MCP` is available as a TypeScript type, not a constructor.

## Install extensions

Import only the plugins you need from `h3-mcp-tools/exts`. Register them on the server that owns the endpoint. Mounted children contribute catalog entries, not protocol methods or HTTP middleware.

```ts
import type { H3Event } from "h3";
import { defineMCP, defineTool } from "h3-mcp-tools";
import { skills, task, tasks } from "h3-mcp-tools/exts";
import type { MCPTask, MCPTasksOptions } from "h3-mcp-tools/exts";

export function buildServer(
  backend: MCPTasksOptions,
  enqueue: (event: H3Event) => Promise<MCPTask>,
) {
  return defineMCP()
    .register(
      skills({
        "review-build": {
          description: "Review a failed build.",
          body: "Find the first failing step. Quote its diagnostic before proposing a fix.",
        },
      }),
    )
    .register(tasks(backend))
    .tool("build", defineTool({ handler: (_call, event) => task(() => enqueue(event)) }));
}
```

[Skills](https://modelcontextprotocol.io/extensions/skills/overview) serves single-file skills. `skills/list` and `skills/get` provide the size and digest of the Markdown clients read at `skill://review-build/SKILL.md` through `resources/read`. A previously registered resource at that URI prevents startup. Directory reads aren't advertised.

[Tasks](https://modelcontextprotocol.io/extensions/tasks/overview) supports polling. `task(create)` waits until operation middleware selects that outcome and the caller advertises `io.modelcontextprotocol/tasks` before calling `create`. Without that capability, the request fails with `-32021` before enqueueing. To support both kinds of client, the handler can use `call.clientCapabilities` to choose between a task and an ordinary result.

Resolve `create` only when `backend.get` can find the task. The backend owns execution, storage, expiry, authorization on every request and validation of the eventual result. `get`, `update` and `cancel` receive the task ID, abort signal and h3 event. `update` also receives `inputResponses`. Return `undefined` from `get` or `false` from a mutation for an unknown task. A tool failure with `isError: true` is a completed call. Reserve `failed` for JSON-RPC errors. The plugin doesn't schedule work, poll or push task updates.

For a `completed` task, `get` can put a live `toolResult(...)` or `MCPToolError` in `result`. To save a finished response instead, use `toolSuccess(data, content?)` or `toolFailure(message)`. These build plain objects from already checked values. Don't serialize the live handler objects.

```ts
import { text, toolFailure, toolSuccess } from "h3-mcp-tools";
import type { MCPTask, MCPTaskDetails } from "h3-mcp-tools/exts";

export function completedBuild(
  task: MCPTask,
  version?: string,
): MCPTaskDetails<{ version: string }> {
  return {
    ...task,
    status: "completed",
    result: version
      ? toolSuccess({ version }, [text(`Built ${version}`)])
      : toolFailure("Build failed. Check the build log."),
  };
}
```

## Write a protocol plugin

`defineMCPPlugin(setup)` returns an options factory. Use `host.extension(id, definition)` to add RPC methods rather than tools. Only `settings` appears under `capabilities.extensions[id]`. Keep backend credentials and other private options in the closure.

```ts
import { defineMCP, defineMCPPlugin, MCPRequestError } from "h3-mcp-tools";

const builds = defineMCPPlugin((host, history: ReadonlyMap<string, string>) =>
  host.extension("com.example/builds", {
    settings: { history: true },
    methods: {
      "builds/get": {
        nameParam: "buildId",
        handler({ params }) {
          const state = typeof params.buildId === "string" && history.get(params.buildId);
          if (!state) throw new MCPRequestError(-32602, "Unknown build");
          return { resultType: "complete", state };
        },
      },
    },
  }),
);

export const server = defineMCP().register(builds(new Map([["42", "completed"]])));
```

Use a reverse-domain prefix you control. Duplicate IDs, duplicate methods and overrides of core methods fail registration. When publishing a plugin, use `h3-mcp-tools` as a peer dependency so the plugin and host share the same result and error constructors.

- `nameParam` requires `Mcp-Name` to mirror that parameter. `handler(call, event)` receives raw parameters after envelope and routing header checks. Validate method-specific fields yourself. `call.page(entries)` paginates filtered entries. `await call.notify(method, params)` opens SSE on the first notification. Stop work on `call.signal` cancellation.
- `requireClientExtension(call.clientCapabilities, id)` checks this request and returns the client's settings. Use it when your protocol requires opt-in. Tool handlers can return `extensionResult(id, run)` to defer a distinct result type until both sides support the extension. Ordinary objects remain tool data. Native `callTool` callers pass `clientCapabilities` in the third argument.
- `host.useProtocol((call, event, next) => …)` wraps registered HTTP methods. Return nothing to continue, return a protocol result to replace dispatch or throw `MCPRequestError(code, message, { data, status })`. Set error headers on `event.res.errHeaders` before streaming. Use `host.use` or operation middleware for checks that must also run on native calls. Listing filters don't authorize execution.

## Tool schemas

`validate.input` checks the arguments before middleware and the handler run. `validate.output` checks the final successful result. Both accept [Standard Schema](https://standardschema.dev/) validators. If a validator supports Standard JSON Schema, `tools/list` publishes its input or output document automatically.

For a validator without a converter, or to replace a converter's result, pass `{ schema, jsonSchema }`. Here the handler returns `"yes"` or `"no"`, but clients receive a boolean:

```ts
import { defineTool } from "h3-mcp-tools";
import { z } from "zod";

export const isOpen = defineTool({
  validate: {
    input: z.object({ state: z.enum(["open", "closed"]) }),
    output: {
      schema: z.enum(["yes", "no"]).transform((answer) => answer === "yes"),
      jsonSchema: { type: "boolean" },
    },
  },
  handler: ({ arguments: { state } }) => (state === "open" ? "yes" : "no"),
});
```

- Input needs an automatic or explicit document with `type: "object"`. Omit `input` for a tool that takes no arguments.
- Output can have a validator alone. Without a converter or explicit document, the server still checks the result but omits `outputSchema` from `tools/list`.

`server.freeze()` or first use checks the documents against JSON Schema 2020-12. A converter that throws fails preparation. An explicit document skips conversion, not validation. Make sure it describes the raw arguments or the final `structuredContent`. The server uses the validator to check values, not a second validation pass against the document.

## Tool results and input requests

Return data directly from a tool. Without an output schema, a string becomes a text block. Use `toolResult({ structuredContent, content })` for custom blocks alongside the validated value. For blocks alone, use `toolResult({ content })`. An output validator still receives `undefined` if you omit the value. Return or throw `new MCPToolError(message)` for a tool failure. Plain objects, including `toolSuccess(...)` and `toolFailure(...)`, are application data in a tool handler.

`text(value)` creates a content block. Prompts can use `promptMessage("user", value)` or `promptMessage("assistant", block)` with a string or any content block.

Use the same [elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation) requests in a tool, prompt, resource or task:

```ts
import {
  defineTool,
  elicitForm,
  inputRequired,
  MCPToolError,
  supportsElicitation,
} from "h3-mcp-tools";

const currency = elicitForm({
  message: "Which currency should the report use?",
  properties: { code: { type: "string", enum: ["EUR", "USD"] } },
  required: ["code"],
});

export const chooseCurrency = defineTool({
  handler({ clientCapabilities, inputResponses }) {
    const answer = inputResponses?.currency;
    if (!answer && supportsElicitation(clientCapabilities, "form")) {
      return inputRequired({ inputRequests: { currency } });
    }
    const code = answer?.content?.code;
    if (code !== "EUR" && code !== "USD") return new MCPToolError("No currency selected.");
    return { code };
  },
});
```

`inputRequired` asks the client to retry the original call. A task instead returns `status: "input_required"` with `inputRequests` from `get` and receives answers in `update`. Keep each request key stable across polls and never reuse it for another question on the same task. Check accepted answers against the options you offered. Never collect secrets in a form.

For an out-of-band step, check `supportsElicitation(clientCapabilities, "url")` and use `elicitURL({ message, url })`. Verify completion for the original user on the server. An `accept` response alone is not proof.

## Resource templates

Register a concrete URI with `server.resource(uri, definition)`. For a family of resources, use `server.resourceTemplate(path, definition)` or the `resourceTemplates` option. Both accept `issues/:id` and `issues/{id}`. Clients see `repo://tracker/issues/{id}` in either case:

```ts
import { defineMCP } from "h3-mcp-tools";

const server = defineMCP({ resourceBaseURI: "repo://tracker/" }).resourceTemplate("issues/:id", {
  name: "Issue",
  handler: ({ uri, params }) => [{ uri, text: `Issue ${params.id}` }],
});

await server.readResource("repo://tracker/issues/42");
```

An absolute address stands alone. Relative addresses resolve against the definition's `baseURI`, then the nearest server's `resourceBaseURI` if `baseURI` is absent. End a directory base with `/` to keep its last segment.

With `h3-mcp-tools/nitro` and `serverDir: "./server"`, `server/mcp/resources/issues/[id].ts` supplies the same template. Route groups such as `(docs)` and a trailing `/index` don't appear in the URI. A file such as `files/[name].json.ts` keeps the `.json` suffix.

Set `uri` when the address doesn't fit a filename. For example, `server/mcp/resources/lookup.ts` can register a required query value:

```ts
import { defineResourceTemplate } from "h3-mcp-tools";

export default defineResourceTemplate({
  name: "Lookup",
  uri: "repo://archive/issues?id={id}",
  handler: ({ uri, params }) => [{ uri, text: `Issue ${params.id}` }],
});
```

Use `{id}` in a file's `uri`. Without braces, Nitro registers a concrete resource. The address replaces the filename, so `lookup` isn't an alias. An explicit registration key in code takes precedence over `uri`.

Use simple, nonempty variables. Separate them with URI delimiters, as in `orgs/{org}/issues/{id}`. The server matches literal text, including query order and trailing slashes, then decodes captures once. It rejects `.`, `..`, slashes, backslashes and NUL in decoded values. Repeated names must have the same value. Catch-all variables, optional expansions such as `{?id}`, and ambiguous pairs such as `{owner}-{name}` aren't supported.

A read contains only the concrete URI. Exact resources win, then narrower templates. Equivalent templates keep the first registration, even when variable names differ. Overlapping templates where neither is narrower, such as `acme/{id}` and `{org}/latest`, fail at `freeze()` or first use.

## Previous API

<details>
<summary>Earlier releases using <code>H3MCP</code> and <code>defineMcpHandler</code></summary>

## Features

- Built with [H3 v2 (beta)](https://h3.dev) for high performance and runtime agnosticity (it can be mounted as a [nested-app](https://h3.dev/guide/basics/nested-apps)).
- It is based on the JSON-RPC protocol to accept commands and return results.
- **Tools**:
  - Simple Tool registration and invocation with built-in input validation via [Standard-Schema](https://github.com/standard-schema/standard-schema).
  - Automatic JSON Schema generation for supported validation libraries.
  - Tool listing method to retrieve all statically registered tools.
  - Custom handlers for listing and calling dynamic tools.
- **Resources**:
  - Support for static resources definition (including batch definition).
  - Support for resource templates.
  - Custom handlers for listing and reading dynamic resources (like fetched from a remote storage).
- **Streaming**:
  - Streaming responses via `ReadableStream` with a simple utility function.

> [!WARNING]  
> Project currently under heavy development. The main scope of this project is to provide a simple MCP server with minimal dependencies, alongside showcasing H3 v2 (beta). If you are looking for more capabilities out of the box I suggest you to look for the official [MCP TS SDK](https://github.com/modelcontextprotocol/typescript-sdk) or the great [TMCP](https://github.com/paoloricciuti/tmcp).

### TODO

- [ ] Support for prompt templates definition
- [ ] Completion API for resources
- [ ] Built-in Streamable HTTP notifications hooks

## Usage

Install the package:

```sh
# ✨ Auto-detect (supports npm, yarn, pnpm, deno and bun)
npx nypm install h3-mcp-tools
```

### `H3MCP` App

The easiest way to get started is to use the `H3MCP` class, which extends H3.

```ts
import { serve } from "h3";
import { H3MCP } from "h3-mcp-tools"; // or from CDN via "https://esm.sh/h3-mcp-tools"
import * as v from "valibot";

const app = new H3MCP({
  name: "My MCP Server",
  version: "1.0.0",
  description: "A sample MCP server built with H3",
});

app.tool(
  {
    name: "echo",
    description: "Echoes back the input",
    schema: v.object({
      input: v.string(),
    }),
  },
  async ({ input }) => {
    return { output: `You said: ${input}` };
  },
);

serve(app);
```

### Tools

You can define tools using the `tool` method on the `H3MCP` instance.

#### Requesting a Tool Call

Do a `POST` request to the `/mcp` endpoint with the following body:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "echo",
    "arguments": {
      "input": "hello from h3"
    }
  }
}
```

You should receive a response like this:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "output": "You said: hello from h3"
  }
}
```

#### Requesting Tool Listing

To list all registered tools, you can make a `POST` request to the `/mcp` endpoint with the following body:

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/list"
}
```

You should receive a response like this:

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "tools": [
      {
        "name": "echo",
        "description": "Echoes back the input",
        "inputSchema": {
          "$schema": "http://json-schema.org/draft-07/schema#",
          "type": "object",
          "properties": {
            "input": { "type": "string" }
          },
          "required": ["input"]
        }
      }
    ]
  }
}
```

### JSON Schema

Only validation libraries supported by [`@standard-community/standard-json`](https://github.com/standard-community/standard-json) are automatically evaluated at runtime. For Valibot and Zod users you should also install the related json schema package (`@valibot/to-json-schema`, `zod-to-json-schema`).

If your validation library is supported by the [`@standard-schema/spec`](https://github.com/standard-schema/standard-schema) but not from the `@standard-community/standard-json`, you can still use it by providing the `jsonSchema` option in the tool definition, like this:

```ts
app.tool(
  {
    name: "test",
    description: "An example tool that echoes back the input",
    jsonSchema: {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      properties: {
        input: { type: "string" },
      },
      required: ["input"],
    },
  },
  async ({ input }) => {
    return { output: `You said: ${input}` };
  },
);
```

### Streaming Responses

While standard SSE (Server-Sent Events) are deprecated in the MCP specification, you can still implement streaming responses using `ReadableStream`. To make things simpler, you can use the `createMcpStream` utility function provided by this package.

You can create a streamable response like this:

```ts
import { serve } from "h3";
import { H3MCP, createMcpStream } from "h3-mcp-tools";
import * as v from "valibot";

const app = new H3MCP({
  name: "My streamable MCP Server",
  version: "1.0.0",
  description: "A sample MCP server built with H3",
});

app.tool(
  {
    name: "stream",
    description: "Streams the current time every second",
    schema: v.optional(
      v.object({
        maxSeconds: v.optional(v.number()),
      }),
    ),
  },
  ({ maxSeconds } = {}, event, { id }) => {
    let count = 0;
    const max = maxSeconds ?? 10;

    const stream = createMcpStream(event, {
      async start(controller) {
        for (let i = 0; i < max; i++) {
          if (count < max) {
            controller.enqueue(new TextEncoder().encode(`Time: ${new Date().toISOString()}\n`));
            count++;
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      },
      finalResponse: {
        jsonrpc: "2.0",
        id,
        result: { message: "Stream completed" },
      },
    });

    event.res.headers.set("Content-Type", "text/event-stream");

    return stream;
  },
);

serve(app);
```

If you include `finalResponse` in the `createMcpStream` options, it will be sent at the end of the stream, allowing you to send a complete JSON-RPC response with the `jsonrpc`, `id`, and `result` fields and the stream will be closed automatically.

### Resources

You can define static resources using the `resource` method, which accepts a `Resource` object. You can also define dynamic resources with custom handlers.

```ts
import { serve } from "h3";
import { H3MCP } from "h3-mcp-tools";

const app = new H3MCP({
  description: "A sample MCP server built with H3",
});

app.resource(
  {
    uri: "hello/world",
    name: "Welcome Resource",
    title: "A simple resource that returns a greeting",
    description: "Returns a greeting message",
    mimeType: "test/plain",
  },
  async ({ uri }) => {
    // uri = "hello/world"
    return { text: `Hello, ${uri}!` };
  },
);

serve(app);
```

#### Batch Resource Definition

You can also define multiple resources at once using the `resource` method, which accepts an array of `Resource` objects and an optional handler, which will be shared among all resources:

```ts
const remotelyFetchedResources = [
  {
    uri: "foo",
    name: "Foo Resource",
    text: "This is a Foo resource",
  },
  {
    uri: "bar",
    name: "Bar Resource",
    text: "This is a Bar resource",
  },
];

app.resource(remotelyFetchedResources, ({ uri }) => {
  return { text: `This is a ${uri} resource` };
});
```

### Custom Handlers

You can override the default behavior for listing and calling tools, or listing and reading resources, by providing your own handlers. This becomes useful when you want to dynamically manage tools or resources to other sources, like a database or a remote API.

```ts
// Override tools/list
app.toolsList(({ tools }) => {
  return {
    tools: [
      ...tools, // Include statically defined tools
      {
        name: "custom-listed-tool",
        description: "A tool added via a custom handler",
      },
    ],
  };
});

// Override tools/call for non-statically defined tools
app.toolsCall(async (params) => {
  if (params.name === "custom-handled-tool") {
    return { result: "Handled by custom toolsCall" };
  }
  // Fallback to default behavior by returning nothing (undefined)
});
```

### Standalone Handler

For more advanced use cases, you can use `defineMcpHandler` to create a standalone handler that can be used as a sub-app.

```ts
import { serve, H3 } from "h3";
import { defineMcpHandler } from "h3-mcp-tools";
import * as v from "valibot";

const mcpHandler = defineMcpHandler({
  serverInfo: {
    name: "My MCP Server",
    version: "1.0.0",
  },
  tools: [
    {
      definition: {
        name: "echo",
        description: "Echoes back the input",
        schema: v.object({
          input: v.string(),
        }),
      },
      handler: async ({ input }) => {
        return { output: `You said: ${input}` };
      },
    },
  ],
});

const app = new H3().all("/mcp", mcpHandler);

serve(app);
```

## Notes

- SSE have been marked as deprecated since MCP spec "2025-03-26", instead you should use `ReadableStream` for streaming responses with `Content-Type: text/event-stream` header. Please also note that you should send a full JSON-RPC response at the end of the stream, with the `jsonrpc`, `id` and `result` fields.

</details>

## Development

<details>

<summary>local development</summary>

- Clone this repository
- Install latest LTS version of [Node.js](https://nodejs.org/en/)
- Enable [Corepack](https://github.com/nodejs/corepack) using `corepack enable`
- Install dependencies using `pnpm install`
- Run interactive tests using `pnpm dev`

</details>

## Credits

Inspired by:

- the official [ModelContextProtocol SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- Paolo Ricciuti's work on [tmcp](https://github.com/paoloricciuti/tmcp)

## License

<!-- automd:contributors license=MIT -->

Published under the [MIT](https://github.com/sandros94/h3-mcp-tools/blob/main/LICENSE) license.
Made by [community](https://github.com/sandros94/h3-mcp-tools/graphs/contributors) 💛
<br><br>
<a href="https://github.com/sandros94/h3-mcp-tools/graphs/contributors">
<img src="https://contrib.rocks/image?repo=sandros94/h3-mcp-tools" />
</a>

<!-- /automd -->

<!-- automd:with-automd -->

---

_🤖 auto updated with [automd](https://automd.unjs.io)_

<!-- /automd -->
