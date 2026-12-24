import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";
import { H3Event, toRequest } from "h3";
import { checkSchema } from "h3-route-tools/internal";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import {
  MCPToolError,
  defineMCP,
  defineMCPHandler,
  defineTool,
  extensionResult,
} from "../../src/core/index.ts";
import type { MCPToolCall } from "../../src/core/index.ts";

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

  it("allows deliberate failures alongside schema-checked successes", async () => {
    const failure = new MCPToolError("Issue not found");
    const validate = { input, output };
    const lookup = defineTool({
      validate,
      handler: (call) => (call.arguments === 7 ? "true" : failure),
    });
    const load = defineTool({
      validate,
      async handler(call, event) {
        if (call.arguments === 0) throw failure;
        return lookup.handler(call, event);
      },
    });
    const event = new H3Event(toRequest("/mcp"));
    const call = { name: "lookup", arguments: 1, signal: event.req.signal };

    expect(lookup.handler(call, event)).toBe(failure);
    await expect(load.handler(call, event)).resolves.toBe(failure);
    await expect(load.handler({ ...call, arguments: 0 }, event)).rejects.toBe(failure);
    await expect(load.handler({ ...call, arguments: 7 }, event)).resolves.toBe("true");
    expectTypeOf<Awaited<ReturnType<typeof load.handler>>>().toEqualTypeOf<"true" | MCPToolError>();
    // @ts-expect-error An ordinary Error is neither a deliberate failure nor a valid string result.
    defineTool({ validate, handler: () => new Error("Internal failure") });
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

  it("requires a document for input and a validator for every supplied document", () => {
    const validateOnly: StandardSchemaV1 = input;
    const describeOnly: StandardJSONSchemaV1 = output;
    const handler = () => "false";

    const entry = { schema: validateOnly, jsonSchema: { type: "object" } };
    const tool = defineTool({ validate: { input: entry, output: validateOnly }, handler });
    expect(tool.validate.input).toBe(entry);
    expect(tool.validate.output).toBe(validateOnly);
    // @ts-expect-error A descriptor cannot omit its validator.
    defineTool({ validate: { input: { jsonSchema: {} } }, handler });
    // @ts-expect-error An explicit output document must be an object.
    defineTool({ validate: { output: { schema: output, jsonSchema: true } }, handler });
    // @ts-expect-error Descriptors cannot hide a non-object input.
    defineTool({ validate: { input: { ...entry, schema: z.string() } }, handler });
    // @ts-expect-error The schema must also describe its input as JSON Schema.
    defineTool({ validate: { input: validateOnly }, handler });
    // @ts-expect-error An output converter alone cannot validate a handler result.
    defineTool({ validate: { output: describeOnly }, handler });
    // @ts-expect-error MCP tool arguments cannot be a string.
    defineTool({ validate: { input: z.string() }, handler });
    // @ts-expect-error MCP tool arguments cannot be an array.
    defineTool({ validate: { input: z.array(z.string()) }, handler });
  });

  it("constrains replacements to declared tool outcomes without widening inference", async () => {
    const handler = (): number => 42;
    const cached = defineTool({ handler, middleware: [() => 5] });
    const server = defineMCP().tool("build", cached);
    const result = await server.callTool("build", {});
    if (result.resultType !== "complete") throw new Error("Expected tool success");
    expectTypeOf(result.structuredContent).toEqualTypeOf<number | undefined>();
    expect(result.structuredContent).toBe(5);

    const wrong = () => ({ cached: true });
    // @ts-expect-error The handler, not middleware, sets the inferred result.
    defineTool({ handler, middleware: [wrong] });
    defineTool({
      handler,
      // @ts-expect-error The tool didn't declare an extension outcome.
      middleware: [() => extensionResult("com.example/jobs", () => ({ resultType: "job" }))],
    });
    // @ts-expect-error Direct registration checks the replacement too.
    defineMCP().tool("broken", { handler, middleware: [wrong] });
    // @ts-expect-error Constructor entries have the same contract.
    defineMCP({ tools: { broken: { handler, middleware: [wrong] } } });
    // @ts-expect-error An HTTP-only definition has the same contract.
    defineMCPHandler({ tools: { broken: { handler, middleware: [wrong] } } });
    // @ts-expect-error Direct registration checks the output schema's input.
    defineMCP().tool("broken", { validate: { output: z.string() }, handler });
  });

  it("keeps extension outcomes distinct from broad schema inputs and ordinary data", async () => {
    const job = () => extensionResult("com.example/jobs", () => ({ resultType: "job" }));
    const validate = { output: z.coerce.number() };
    // @ts-expect-error Unknown schema input does not declare a job outcome.
    defineTool({ validate, handler: () => 42, middleware: [job] });
    // @ts-expect-error Inline registrations must not mistake a job for schema input either.
    defineMCP().tool("broken", { validate, handler: () => 42, middleware: [job] });
    // @ts-expect-error The extension's id field does not make it an ordinary record.
    defineTool({ handler: (): { id: string } => ({ id: "42" }), middleware: [job] });
    const cached = defineTool({ validate, handler: job, middleware: [() => "42", job] });
    const result = await defineMCP({ tools: { cached } }).callTool("cached", {});
    expectTypeOf(result.resultType).toEqualTypeOf<"complete" | "input_required" | "job">();
    expect(result).toMatchObject({ resultType: "complete", structuredContent: 42 });
  });

  it("contextually types next for inline registrations", async () => {
    const server = defineMCP({
      tools: { first: { handler: () => 1, middleware: [(_call, _event, next) => next()] } },
    }).tool("second", { handler: () => 2, middleware: [(_call, _event, next) => next()] });
    await expect(server.callTool("first", {})).resolves.toMatchObject({ structuredContent: 1 });
    await expect(server.callTool("second", {})).resolves.toMatchObject({ structuredContent: 2 });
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

describe("MCPToolError", () => {
  it("keeps the public message separate from the original cause", () => {
    const cause = new Error("Private database details");
    const failure = new MCPToolError("Issue not found", { cause });

    expect(failure).toBeInstanceOf(Error);
    expect(failure.name).toBe("MCPToolError");
    expect(failure.message).toBe("Issue not found");
    expect(failure.cause).toBe(cause);
    expect(JSON.stringify(failure)).not.toContain(cause.message);
  });

  it("recognizes deliberate failures by identity, not by shape", () => {
    const failure: unknown = new MCPToolError("Issue not found");

    expect.assert(MCPToolError.isMCPToolError(failure));
    expectTypeOf(failure).toEqualTypeOf<MCPToolError>();
    expect(MCPToolError.isMCPToolError(new Error(failure.message))).toBe(false);
    expect(MCPToolError.isMCPToolError({ name: failure.name, message: failure.message })).toBe(
      false,
    );
    expect(MCPToolError.isMCPToolError(Object.create(MCPToolError.prototype))).toBe(false);
    expect(MCPToolError.isMCPToolError(null)).toBe(false);
  });
});
