import { H3Event, toRequest } from "h3";
import { describe, expect, expectTypeOf, it, vi } from "vitest";

import { defineMCP, definePrompt } from "../../src/core/index.ts";
import type { MCPPromptMessage } from "../../src/core/index.ts";

const messages = [{ role: "user", content: { type: "text", text: "Start a review" } }] as const;

describe("definePrompt", () => {
  it("preserves a reusable definition without running its handler", () => {
    const definition = { handler: vi.fn<() => typeof messages>(() => messages) };

    const prompt = definePrompt(definition);

    expect(prompt).toBe(definition);
    expect(definition.handler).not.toHaveBeenCalled();
    expectTypeOf<ReturnType<typeof prompt.handler>>().toEqualTypeOf<typeof messages>();
    expectTypeOf<Parameters<typeof prompt.handler>[0]["arguments"]>().toEqualTypeOf<
      Record<string, never>
    >();
  });

  it("infers required and optional arguments for middleware and the handler", async () => {
    const prompt = definePrompt({
      description: "Summarize an issue",
      arguments: {
        issue: { required: true },
        language: { description: "Response language" },
        style: { required: false },
      },
      middleware: [
        (call, event, next) => {
          expectTypeOf(call.arguments.issue).toBeString();
          expectTypeOf(call.arguments.style).toEqualTypeOf<string | undefined>();
          expectTypeOf(event).toEqualTypeOf<H3Event>();
          return next();
        },
      ],
      async handler(call, event) {
        expectTypeOf(call.arguments.issue).toBeString();
        expectTypeOf(call.arguments.language).toEqualTypeOf<string | undefined>();
        expectTypeOf(event).toEqualTypeOf<H3Event>();
        expect(call.name).toBe("issues.summarize");
        expect(call.signal).toBe(event.req.signal);
        const text = `Summarize ${call.arguments.issue} in ${call.arguments.language ?? "English"}`;
        return [{ role: "user", content: { type: "text", text } }];
      },
    });
    const event = new H3Event(toRequest("/mcp"));

    const result = await prompt.handler(
      { name: "issues.summarize", arguments: { issue: "42" }, signal: event.req.signal },
      event,
    );

    expectTypeOf(result[0].role).toEqualTypeOf<"user">();
    expect(result[0].content.text).toBe("Summarize 42 in English");
  });

  it("completes only declared arguments with partial context", async () => {
    const prompt = definePrompt({
      arguments: { project: { required: true }, issue: { required: true } },
      async complete(call, event) {
        expectTypeOf(call.argument.name).toEqualTypeOf<"project" | "issue">();
        expectTypeOf(call.context?.arguments?.issue).toEqualTypeOf<string | undefined>();
        expectTypeOf(event).toEqualTypeOf<H3Event>();
        return { values: [`${call.context?.arguments?.project}-${call.argument.value}2`] };
      },
      handler: () => messages,
    });
    const event = new H3Event(toRequest("/mcp"));

    const suggestions = await prompt.complete?.(
      {
        name: "review",
        argument: { name: "issue", value: "4" },
        context: { arguments: { project: "APP" } },
        signal: event.req.signal,
      },
      event,
    );

    expect(suggestions).toEqual({ values: ["APP-42"] });
  });

  it("accepts text, images, audio, resource links and embedded resources", () => {
    const uri = "repo://issues/42";
    const transcript = [
      ...messages,
      { role: "user", content: { type: "image", mimeType: "image/png", data: "AA==" } },
      { role: "assistant", content: { type: "audio", mimeType: "audio/wav", data: "AA==" } },
      { role: "user", content: { type: "resource_link", uri, name: "Issue" } },
      {
        role: "user",
        content: {
          type: "resource",
          resource: { uri, mimeType: "text/plain", text: "Issue details" },
        },
      },
      {
        role: "user",
        content: {
          type: "resource",
          resource: { uri, mimeType: "application/octet-stream", blob: "AA==" },
        },
      },
    ] as const satisfies readonly MCPPromptMessage[];

    const prompt = definePrompt({ handler: () => transcript });

    expectTypeOf<ReturnType<typeof prompt.handler>>().toEqualTypeOf<typeof transcript>();
  });

  it("checks direct prompt handlers as well as reusable definitions", async () => {
    const server = defineMCP().prompt("issue", { handler: () => messages });
    await expect(server.getPrompt("issue", {})).resolves.toMatchObject({ messages });
    // @ts-expect-error A direct registration must return valid content blocks too.
    defineMCP().prompt("broken", { handler: () => [{ role: "user", content: {} }] });
    // @ts-expect-error The same requirement applies to the constructor catalog.
    defineMCP({ prompts: { broken: { handler: () => [{ role: "user", content: {} }] } } });
  });

  it("rejects invalid prompt definitions and calls", () => {
    const handler = () => messages;
    const prompt = definePrompt({ arguments: { issue: { required: true } }, handler });
    type Args = Parameters<typeof prompt.handler>[0]["arguments"];

    expectTypeOf<{ issue: string }>().toExtend<Args>();
    expectTypeOf<{}>().not.toExtend<Args>();
    expectTypeOf<{ issue: number }>().not.toExtend<Args>();
    // @ts-expect-error A descriptor uses a boolean required flag.
    definePrompt({ arguments: { issue: { required: "yes" } }, handler });
    // @ts-expect-error MCP prompt messages have only user and assistant roles.
    definePrompt({ handler: () => [{ role: "system", content: { type: "text", text: "Hi" } }] });
    // @ts-expect-error Text blocks require text.
    definePrompt({ handler: () => [{ role: "user", content: { type: "text" } }] });
    // @ts-expect-error Completion values must be strings.
    definePrompt({ arguments: { issue: {} }, handler, complete: () => ({ values: [42] }) });
  });
});
