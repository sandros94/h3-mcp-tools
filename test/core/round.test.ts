import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

import {
  defineMCP,
  defineTool,
  defineResource,
  definePrompt,
  elicitForm,
  elicitURL,
  inputRequired,
  readInputResponses,
  supportsElicitation,
  withProgress,
} from "../../src/core/index.ts";

const version = "2026-07-28";
const prefix = "io.modelcontextprotocol/";
const question = {
  method: "elicitation/create",
  params: {
    message: "Which issue?",
    requestedSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
} as const;
function post(id: number, capabilities: object, params: object = {}) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "accept": "application/json, text/event-stream",
      "mcp-method": "tools/call",
      "mcp-name": "lookup",
      "mcp-protocol-version": version,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "lookup",
        _meta: {
          [prefix + "protocolVersion"]: version,
          [prefix + "clientCapabilities"]: capabilities,
          progressToken: 0,
        },
        ...params,
      },
    }),
  };
}

describe("elicitation", () => {
  it("infers required keys and restricts form fields to MCP types", () => {
    const request = elicitForm({
      message: "Which issue?",
      properties: { id: { type: "string" } },
      required: ["id"],
    });
    expect(request).toStrictEqual(question);
    expectTypeOf(request.params.requestedSchema.properties.id.type).toEqualTypeOf<"string">();
    const form = elicitForm({
      message: "Choose",
      properties: {
        currency: { type: "string", enum: ["EUR", "USD"] },
        tags: { type: "array", items: { anyOf: [{ const: "new", title: "New" }] } },
        ids: { type: "array", items: { type: "string", enum: ["a", "b"] } },
        limit: { type: "integer", minimum: 1 },
        notify: { type: "boolean", default: false },
      },
      required: ["currency"],
    });
    expectTypeOf<
      (typeof form.params.requestedSchema.properties.currency.enum)[number]
    >().toEqualTypeOf<"EUR" | "USD">();
    expect(() => inputRequired({ inputRequests: { form } })).not.toThrow();
    const url = elicitURL({ message: "Link account", url: "https://example.com/connect" });
    expect(url).toEqual({
      method: "elicitation/create",
      params: { mode: "url", message: "Link account", url: "https://example.com/connect" },
    });
    expect(() => elicitURL({ message: "Link", url: "/relative" })).toThrow(/absolute/);
    expect(() =>
      elicitForm({
        message: "?",
        properties: { id: { type: "string" } },
        // @ts-expect-error A required field must appear in properties.
        required: ["typo"],
      }),
    ).toThrow(/typo/);
    // @ts-expect-error String choices cannot be numbers.
    elicitForm({ message: "?", properties: { id: { type: "string", enum: [42] } } });
    elicitForm({
      message: "?",
      // @ts-expect-error Arrays are restricted to multi-select enums.
      properties: { ids: { type: "array", items: { type: "integer" } } },
    });
  });

  it("only allows accepted answers to carry content", () => {
    const decline = readInputResponses({ issue: { action: "decline" } }).issue;
    expect.assert(decline?.action === "decline");
    expectTypeOf(decline.content).toEqualTypeOf<undefined>();
    expect(() => readInputResponses({ issue: { action: "cancel", content: {} } })).toThrow(
      "Invalid params",
    );
  });

  it("checks explicit and implicit form support separately from URL support", () => {
    for (const [elicitation, form, url] of [
      [undefined, false, false],
      [{}, true, false],
      [{ form: {} }, true, false],
      [{ url: {} }, false, true],
      [{ form: {}, url: {} }, true, true],
      [{ form: true }, false, false],
      [[], false, false],
    ] as const) {
      expect(supportsElicitation({ elicitation }, "form")).toBe(form);
      expect(supportsElicitation({ elicitation }, "url")).toBe(url);
    }
    expect(supportsElicitation(undefined, "form")).toBe(false);
  });
});

describe("inputRequired", () => {
  it("checks elicitation schemas against the supported JSON Schema dialect", () => {
    const issue = elicitForm({
      message: "Which issue?",
      properties: { id: { type: "string", minLength: -1 } },
    });
    expect(() => inputRequired({ inputRequests: { issue } })).toThrow(/Invalid elicitation/);
    const requestedSchema = { ...question.params.requestedSchema, $schema: "https://example.org" };
    const other = { ...question, params: { ...question.params, requestedSchema } };
    expect(() => inputRequired({ inputRequests: { other } })).toThrow(/Unsupported dialect/);
  });

  it("checks elicitation modes, skips output validation for intermediate results and starts a fresh call on retry", async () => {
    const output = vi.fn<(text: string) => number>((text) => Number(text));
    const mcp = defineMCP({
      tools: {
        lookup: defineTool({
          validate: { output: z.string().transform(output).pipe(z.number()) },
          handler(call) {
            const answer = call.inputResponses?.issue;
            const id = answer?.content?.id;
            if (answer?.action === "accept" && typeof id === "string")
              return withProgress(async (progress) => {
                await progress?.({ progress: 1 });
                return id;
              });
            return inputRequired({ inputRequests: { issue: question } });
          },
        }),
      },
    });
    for (const capabilities of [{}, { elicitation: { url: {} } }]) {
      const response = await mcp.request("/", post(0, capabilities));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { code: -32021, data: { requiredCapabilities: { elicitation: { form: {} } } } },
      });
    }
    const clientCapabilities = { elicitation: {} };
    const first = await mcp.request("/", post(1, clientCapabilities));
    const interim = { resultType: "input_required", inputRequests: { issue: question } };
    expect(await first.json()).toEqual({ jsonrpc: "2.0", id: 1, result: interim });
    expect(await mcp.callTool("lookup", {}, { clientCapabilities })).toEqual(interim);
    expect(output).not.toHaveBeenCalled();
    const inputResponses = { issue: { action: "accept", content: { id: "42" } } } as const;
    for (const capabilities of [{}, clientCapabilities]) {
      const retry = await mcp.request("/", post(2, capabilities, { inputResponses }));
      expect(retry.headers.get("content-type")).toBe("text/event-stream");
      const frames = (await retry.text())
        .trim()
        .split("\n\n")
        .map((line) => JSON.parse(line.slice(6)) as unknown);
      expect(frames).toMatchObject([
        { method: "notifications/progress", params: { progress: 1, progressToken: 0 } },
        { id: 2, result: { resultType: "complete", structuredContent: 42 } },
      ]);
    }
    expect(output).toHaveBeenCalledTimes(2);
    expect(await mcp.callTool("lookup", {}, { clientCapabilities, inputResponses })).toMatchObject({
      structuredContent: 42,
    });
    const invalid = await mcp.request(
      "/",
      post(3, clientCapabilities, { inputResponses: { issue: { action: "invalid" } } }),
    );
    expect(await invalid.json()).toMatchObject({ error: { code: -32602 } });
  });

  it("keeps retries stateless, omits resource cache hints and does not infer a round from application data", async () => {
    const wait = inputRequired({ requestState: "try-later" });
    const mcp = defineMCP({
      tools: {
        value: defineTool({
          handler: () => ({ resultType: "input_required", requestState: "raw" }),
        }),
      },
      prompts: { summary: definePrompt({ handler: () => wait }) },
      resources: {
        "repo://guide": defineResource({
          name: "Guide",
          handler: ({ requestState }) => (requestState === "try-later" ? [] : wait),
        }),
      },
    });
    const expected = { resultType: "input_required", requestState: "try-later" };
    expect(await mcp.getPrompt("summary", {})).toEqual(expected);
    expect(await mcp.readResource("repo://guide")).toEqual(expected);
    expect(await mcp.readResource("repo://guide", { requestState: "try-later" })).toMatchObject({
      resultType: "complete",
      contents: [],
    });
    expect(await mcp.callTool("value", {})).toMatchObject({
      resultType: "complete",
      structuredContent: { requestState: "raw" },
    });
  });
});
