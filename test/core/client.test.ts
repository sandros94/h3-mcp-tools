import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  defineMCP,
  defineTool,
  elicitForm,
  inputRequired,
  MCPRequestError,
  resourceNotFound,
  withProgress,
} from "h3-mcp-tools";
import type { MCP } from "h3-mcp-tools";
import { task, tasks } from "h3-mcp-tools/exts";
import { describe, expect, it } from "vitest";
import { z } from "zod";

function transport(server: Pick<MCP, "fetch">, headers?: HeadersInit) {
  return new StreamableHTTPClientTransport(new URL("https://example.test/mcp"), {
    fetch: (input, init) => server.fetch(new Request(input, init)),
    requestInit: { headers },
  });
}

const info = { name: "integration", version: "1" };
const versionNegotiation = { mode: "auto" } as const;

describe("MCP TypeScript client", () => {
  it("discovers schemas, mirrors arguments and follows the streamed tool result", async ({
    onTestFinished,
  }) => {
    const server = defineMCP({ serverInfo: info })
      .tool(
        "lookup",
        defineTool({
          validate: {
            input: z.object({ id: z.string().meta({ "x-mcp-header": "issue" }) }),
            output: z.object({ id: z.string() }),
          },
          handler: ({ arguments: args }) =>
            withProgress(async (progress) => {
              await progress?.({ progress: 1 });
              return args;
            }),
        }),
      )
      .resourceTemplate("repo://issues/:id", {
        name: "Issue",
        handler: ({ params, uri }) =>
          params.id === "1" ? [{ uri, text: "Open" }] : resourceNotFound(),
      });
    const client = new Client(info, { versionNegotiation });
    onTestFinished(() => client.close());
    await client.connect(transport(server));
    expect(client.getDiscoverResult()?.supportedVersions).toEqual(["2026-07-28"]);
    expect((await client.listTools()).tools).toMatchObject([{ name: "lookup" }]);
    const updates: number[] = [];
    const result = await client.callTool(
      { name: "lookup", arguments: { id: "café" } },
      {
        onprogress: ({ progress }) => {
          updates.push(progress);
        },
      },
    );
    expect(updates).toEqual([1]);
    expect(result.structuredContent).toEqual({ id: "café" });
    expect(await client.readResource({ uri: "repo://issues/1" })).toMatchObject({
      contents: [{ text: "Open" }],
    });
    await expect(client.readResource({ uri: "repo://issues/2" })).rejects.toMatchObject({
      code: -32602,
      data: { uri: "repo://issues/2" },
    });
  });

  it("fulfils a form by repeating the tool call with the answer", async ({ onTestFinished }) => {
    const server = defineMCP().tool(
      "greet",
      defineTool({
        handler({ inputResponses }) {
          if (!inputResponses)
            return inputRequired({
              inputRequests: {
                guest: elicitForm({
                  message: "Who should we greet?",
                  properties: { name: { type: "string" } },
                  required: ["name"],
                }),
              },
            });
          return { name: inputResponses.guest?.content?.name };
        },
      }),
    );
    const client = new Client(info, {
      versionNegotiation,
      capabilities: { elicitation: { form: {} } },
    });
    onTestFinished(() => client.close());
    client.setRequestHandler("elicitation/create", () => ({
      action: "accept" as const,
      content: { name: "Ada" },
    }));
    await client.connect(transport(server));
    expect(await client.callTool({ name: "greet" })).toMatchObject({
      structuredContent: { name: "Ada" },
    });
  });

  it("negotiates Tasks and mirrors the task ID when polling", async ({ onTestFinished }) => {
    const id = "io.modelcontextprotocol/tasks";
    const now = new Date().toISOString();
    const job = {
      taskId: "job-1",
      createdAt: now,
      lastUpdatedAt: now,
      ttlMs: 60000,
      status: "working",
    } as const;
    const server = defineMCP()
      .register(
        tasks({
          get: ({ taskId }) => (taskId === job.taskId ? job : undefined),
          cancel: () => false,
          update: () => false,
        }),
      )
      .tool("report", defineTool({ handler: () => task(() => job) }));
    const client = new Client(info, {
      versionNegotiation,
      extensions: [
        {
          id,
          setup(ctx) {
            ctx.acceptResultType("tools/call", "task");
          },
        },
      ],
    });
    onTestFinished(() => client.close());
    await client.connect(transport(server));
    const schema = z.object({ taskId: z.string(), status: z.literal("working") });
    const created = await client.request(
      { method: "tools/call", params: { name: "report" } },
      schema.extend({ resultType: z.literal("task") }),
    );
    const result = await client.request(
      { method: "tasks/get", params: { taskId: created.taskId } },
      schema,
    );
    expect(result).toEqual({ taskId: job.taskId, status: "working" });
  });

  it("keeps protected tools discoverable and accepts an authenticated retry", async ({
    onTestFinished,
  }) => {
    const server = defineMCP().tool(
      "profile",
      defineTool({
        handler(_, event) {
          if (event.req.headers.get("authorization") !== "Bearer example") {
            event.res.errHeaders.set("www-authenticate", 'Bearer scope="profile"');
            throw new MCPRequestError(401, "Sign in", { status: 401 });
          }
          return "Ada";
        },
      }),
    );
    const guest = new Client(info, { versionNegotiation });
    onTestFinished(() => guest.close());
    await guest.connect(transport(server));
    expect((await guest.listTools()).tools).toMatchObject([{ name: "profile" }]);
    await expect(guest.callTool({ name: "profile" })).rejects.toMatchObject({ status: 401 });

    const member = new Client(info, { versionNegotiation });
    onTestFinished(() => member.close());
    await member.connect(transport(server, { authorization: "Bearer example" }));
    expect(await member.callTool({ name: "profile" })).toMatchObject({
      content: [{ text: "Ada" }],
    });
  });
});
