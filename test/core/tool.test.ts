import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";
import { H3Event, toRequest } from "h3";
import { checkSchema } from "h3-route-tools/internal";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import { defineTool } from "../../src/core/index.ts";
import type { MCPSchema, MCPToolCall } from "../../src/core/index.ts";

const input = z.object({ id: z.string() }).transform(({ id }) => Number(id));
const output = z.stringbool();

describe("defineTool", () => {
  it("preserves a reusable definition and infers both transformation directions", async () => {
    const validate = { input, output };
    const lookup = defineTool({
      description: "Check whether an issue exists",
      annotations: { readOnlyHint: true },
      validate,
      middleware: [
        (call, event, next) => {
          expectTypeOf(call.arguments).toEqualTypeOf<number>();
          expectTypeOf(event).toEqualTypeOf<H3Event>();
          return next();
        },
      ],
      async handler(call, event) {
        expectTypeOf(call).toEqualTypeOf<MCPToolCall<number>>();
        expectTypeOf(event).toEqualTypeOf<H3Event>();
        expect(call.name).toBe("issues.lookup");
        expect(call.signal).toBe(event.req.signal);
        return String(call.arguments === 7);
      },
    });
    const event = new H3Event(toRequest("/mcp"));

    expect(lookup.validate).toBe(validate);
    expectTypeOf(lookup.validate.input).toEqualTypeOf<typeof input>();
    const checked = await checkSchema(lookup.validate.input, { id: "007" });
    expect.assert(checked.kind === "success");

    const result = await lookup.handler(
      { name: "issues.lookup", arguments: checked.value, signal: event.req.signal },
      event,
    );
    expectTypeOf(result).toEqualTypeOf<string>();
    expect(await checkSchema(lookup.validate.output, result)).toEqual({
      kind: "success",
      value: true,
    });
  });

  it("keeps plain handler results without requiring schemas", () => {
    const definition = { handler: () => ({ content: "data", isError: false }) };
    const tool = defineTool(definition);

    expect(tool).toBe(definition);
    expectTypeOf<ReturnType<typeof tool.handler>>().toEqualTypeOf<{
      content: string;
      isError: boolean;
    }>();
    expectTypeOf<Parameters<typeof tool.handler>[0]["arguments"]>().toEqualTypeOf<
      Record<string, never>
    >();
  });

  it("requires both Standard interfaces and an object input, but allows scalar output", () => {
    const validateOnly: StandardSchemaV1 = input;
    const describeOnly: StandardJSONSchemaV1 = output;
    const handler = () => "false";

    expectTypeOf<MCPSchema>().toEqualTypeOf<StandardSchemaV1 & StandardJSONSchemaV1>();
    defineTool({ validate: { input }, handler });
    defineTool({ validate: { output }, handler });
    // @ts-expect-error The schema must also describe its input as JSON Schema.
    defineTool({ validate: { input: validateOnly }, handler });
    // @ts-expect-error An output converter alone cannot validate a handler result.
    defineTool({ validate: { output: describeOnly }, handler });
    // @ts-expect-error MCP tool arguments cannot be a string.
    defineTool({ validate: { input: z.string() }, handler });
    // @ts-expect-error MCP tool arguments cannot be an array.
    defineTool({ validate: { input: z.array(z.string()) }, handler });
    // @ts-expect-error Registration supplies the name.
    defineTool({ name: "lookup", handler });
  });

  it("does not widen the schemas to fit a handler", () => {
    const validate = { input, output };

    const tool = defineTool({ validate, handler: (call) => String(call.arguments === 7) });
    expectTypeOf<ReturnType<typeof tool.handler>>().toEqualTypeOf<string>();
    // @ts-expect-error The handler receives a number, not the original object.
    defineTool({ validate, handler: (call: MCPToolCall<{ id: string }>) => call.arguments.id });
    // @ts-expect-error The output schema accepts a string, not its boolean output.
    defineTool({ validate, handler: () => true });
    // @ts-expect-error An async handler has the same output constraint.
    defineTool({ validate, handler: async () => true });
  });
});
