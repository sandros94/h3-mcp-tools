import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as mini from "zod/mini";

import { defineMCP, defineTool } from "../../src/core/index.ts";
import type { MCPSchema } from "../../src/core/index.ts";

function schema(document: Record<string, unknown>): MCPSchema {
  const standard = z.object({})["~standard"];
  return {
    "~standard": { ...standard, jsonSchema: { input: () => document, output: () => document } },
  };
}

describe("defineMCP", () => {
  it("rejects malformed schemas, unsupported dialects and unresolved references at preparation", () => {
    const prepare = (document: Record<string, unknown>, direction: "input" | "output") => {
      const tool = defineTool({ validate: { [direction]: schema(document) }, handler: () => true });
      return defineMCP({ tools: { lookup: tool } }).freeze();
    };
    for (const direction of ["input", "output"] as const) {
      for (const field of [
        { type: "bogus" },
        { maxLength: -1 },
        { $ref: "https://example.test/other" },
        { $ref: "#/$defs/missing" },
      ]) {
        expect(() => prepare({ type: "object", properties: { id: field } }, direction)).toThrow(
          new RegExp(`${direction}.*lookup`),
        );
      }
      expect(() =>
        prepare({ type: "object", $schema: "https://example.test/unknown" }, direction),
      ).toThrow(/dialect/);
      expect(() =>
        prepare(
          {
            type: "object",
            $defs: { id: { type: "string" } },
            properties: { id: { $ref: "#/$defs/id" }, parent: { $ref: "#" } },
            examples: [{ "$ref": "literal", "x-mcp-header": false }],
          },
          direction,
        ),
      ).not.toThrow();
    }
  });

  it("checks explicit documents and rejects missing input conversion and failed output conversion", () => {
    const input = mini.object({ id: mini.string() });
    const output = z.string().transform(Number);
    const handler = () => "007";
    // @ts-expect-error A validator without a converter needs an explicit input document.
    const missing = defineTool({ validate: { input }, handler });
    expect(() => defineMCP({ tools: { missing } }).freeze()).toThrow(
      /input schema of tool missing/,
    );
    const failed = defineTool({ validate: { output }, handler });
    expect(() => defineMCP({ tools: { failed } }).freeze()).toThrow(/output schema of tool failed/);

    for (const jsonSchema of [
      { type: "string" },
      { type: "object", properties: { id: { type: "bogus" } } },
      { type: "object", properties: { id: { "type": "number", "x-mcp-header": "id" } } },
      { type: "object", $ref: "#/$defs/missing" },
    ]) {
      const lookup = defineTool({ validate: { input: { schema: input, jsonSchema } }, handler });
      expect(() => defineMCP({ tools: { lookup } }).freeze()).toThrow(/lookup/);
    }
    const bad = defineTool({
      validate: {
        output: { schema: output, jsonSchema: { $schema: "https://example.test/other" } },
      },
      handler,
    });
    expect(() => defineMCP({ tools: { bad } }).freeze()).toThrow(
      /dialect in output schema of tool bad/,
    );
    const lookup = defineTool({
      validate: { input: { schema: input, jsonSchema: mini.toJSONSchema(input, { io: "input" }) } },
      handler,
    });
    expect(() => defineMCP({ tools: { lookup } }).freeze()).not.toThrow();
  });

  it("refuses ambiguous header declarations and paths crossing arrays or alternatives", () => {
    const field = z.string().meta({ "x-mcp-header": "Issue" });
    for (const input of [
      z.object({ id: field, other: z.string().meta({ "x-mcp-header": "issue" }) }),
      z.object({ ids: z.array(field) }),
      z.object({ id: z.union([field, z.number()]) }),
      z.object({ id: z.number().meta({ "x-mcp-header": "id" }) }),
    ]) {
      const lookup = defineTool({ validate: { input }, handler: () => true });
      expect(() => defineMCP({ tools: { lookup } }).freeze()).toThrow(/lookup/);
    }
  });

  it("checks nested mirrors on the raw input before defaults and transformations", async () => {
    const transform = vi.fn<(id: number) => string>(String);
    const lookup = defineTool({
      validate: {
        input: z.object({
          info: z.object({
            id: z.int().meta({ "x-mcp-header": "id" }).transform(transform),
            open: z.boolean().meta({ "x-mcp-header": "open" }),
            label: z.string().meta({ "x-mcp-header": "label" }).default("anonymous"),
          }),
        }),
      },
      handler: ({ arguments: args }) => args.info,
    });
    const server = defineMCP({ tools: { lookup } });
    const method = "tools/call";
    const version = "2026-07-28";
    const body = JSON.stringify({
      jsonrpc: "2.0",
      method,
      id: 0,
      params: {
        name: "lookup",
        arguments: { info: { id: 42, open: false } },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    });
    async function send(overrides: Record<string, string>) {
      return server.request("/", {
        method: "POST",
        body,
        headers: {
          "mcp-method": method,
          "mcp-protocol-version": version,
          "content-type": "application/json",
          "accept": "application/json, text/event-stream",
          "mcp-name": "lookup",
          "mcp-param-id": "42.0",
          "mcp-param-open": "false",
          ...overrides,
        },
      });
    }
    const mismatches: Record<string, string>[] = [
      { "mcp-param-open": "False" },
      { "mcp-param-label": "anonymous" },
      { "mcp-param-id": "43" },
    ];
    for (const headers of mismatches) {
      const response = await send(headers);
      expect(response.status).toBe(400);
    }
    expect(transform).not.toHaveBeenCalled();
    expect(await (await send({})).json()).toMatchObject({
      result: { structuredContent: { id: "42", open: false, label: "anonymous" } },
    });
    expect(transform).toHaveBeenCalledOnce();
  });
});
