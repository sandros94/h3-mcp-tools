import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";

import {
  defineMCP,
  definePrompt,
  defineTool,
  promptMessage,
  text,
  toolFailure,
  toolResult,
  toolSuccess,
} from "../../src/core/index.ts";
import type { MCPContent, MCPToolResult } from "../../src/core/index.ts";

const image = { type: "image", mimeType: "image/png", data: "AA==" } as const;

describe("tool results", () => {
  it("requires a MIME type for embedded prompt resources but not tool resources", () => {
    const resource = { uri: "repo://docs/page", text: "Guide" };
    const block = { type: "resource", resource } as const;
    expectTypeOf(block).toExtend<MCPContent>();
    // @ts-expect-error Embedded prompt resources must specify their MIME type.
    promptMessage("user", block);
    promptMessage("user", { type: "resource", resource: { ...resource, mimeType: "text/plain" } });
  });

  it("returns content without inventing structured data and shares blocks with prompts", async () => {
    const content = [text("Preview"), image];
    const preview = toolResult({ content });
    const server = defineMCP()
      .tool("preview", defineTool({ handler: () => preview }))
      .prompt(
        "describe",
        definePrompt({
          handler: () => [promptMessage("user", "Preview"), promptMessage("assistant", image)],
        }),
      );
    const result = await server.callTool("preview", {});
    expect.assert(result.resultType === "complete");
    expectTypeOf(result.structuredContent).toEqualTypeOf<undefined>();
    expect(result).toStrictEqual({
      resultType: "complete",
      content: [{ type: "text", text: "Preview" }, image],
    });
    expect(await server.getPrompt("describe", {})).toMatchObject({
      messages: [
        { role: "user", content: content[0] },
        { role: "assistant", content: image },
      ],
    });
    expectTypeOf(text("Hello").type).toEqualTypeOf<"text">();
    expectTypeOf(content).toExtend<readonly MCPContent[]>();
    // @ts-expect-error Content alone cannot supply a required string.
    defineTool({ validate: { output: z.string() }, handler: () => preview });
    // @ts-expect-error An explicit result needs content or a structured value.
    toolResult({});
  });

  it("rejects non-finite structured numbers instead of silently publishing null", async () => {
    const server = defineMCP().tool("score", { handler: () => ({ scores: [Infinity] }) });
    await expect(server.callTool("score", {})).rejects.toThrow(/finite/);
    expect(() => toolSuccess(NaN)).toThrow(/finite/);
  });

  it("checks binary content and embedded resources after operation middleware", async () => {
    const uri = "repo://docs/page";
    const invalid = [
      { ...image, data: "!" },
      { type: "audio", mimeType: "invalid", data: "AA==" },
      { type: "resource_link", uri: "relative", name: "Page" },
      { type: "resource", resource: { uri, mimeType: "text/plain", blob: "???=" } },
    ] as const;
    for (const block of invalid) {
      const server = defineMCP()
        .tool("preview", defineTool({ handler: () => toolResult({ content: [block] }) }))
        .prompt(
          "describe",
          definePrompt({ middleware: [() => [promptMessage("user", block)]], handler: () => [] }),
        );
      await expect(server.callTool("preview", {})).rejects.toThrow(TypeError);
      await expect(server.getPrompt("describe", {})).rejects.toThrow(TypeError);
    }
    const server = defineMCP().resource(uri, {
      name: "Page",
      handler: () => [{ uri, blob: "no!" }],
    });
    await expect(server.readResource(uri)).rejects.toThrow(TypeError);
  });

  it("still checks the final output once, even with custom content", async () => {
    const transform = vi.fn<(value: string) => number>((value) => value.length);
    const validate = { output: z.string().transform(transform).pipe(z.number()) };
    const server = defineMCP()
      .tool(
        "length",
        defineTool({
          validate,
          handler: () => toolResult({ structuredContent: "abc", content: [image] }),
        }),
      )
      .tool(
        "missing",
        defineTool({
          validate,
          // @ts-expect-error Replacements must supply the output schema's input.
          middleware: [() => toolResult({ content: [image] })],
          handler: () => "abc",
        }),
      );
    expect(await server.callTool("length", {})).toEqual(toolSuccess(3, [image]));
    await expect(server.callTool("missing", {})).rejects.toThrow(
      "Invalid output from tool missing",
    );
    expect(transform).toHaveBeenCalledOnce();
  });

  it("constructs plain results for storage without changing what ordinary tool returns mean", async () => {
    const success = toolSuccess({ currency: "EUR" });
    const failure = toolFailure("Try another year");
    expectTypeOf(success.structuredContent.currency).toEqualTypeOf<"EUR">();
    expectTypeOf(failure.isError).toEqualTypeOf<true>();
    expectTypeOf(success).toExtend<MCPToolResult<{ currency: string }>>();
    expect(success).toEqual({
      resultType: "complete",
      structuredContent: { currency: "EUR" },
      content: [{ type: "text", text: '{"currency":"EUR"}' }],
    });
    expect(failure).toEqual({
      resultType: "complete",
      isError: true,
      content: [{ type: "text", text: "Try another year" }],
    });
    expect(toolSuccess(false, [])).toEqual({
      resultType: "complete",
      structuredContent: false,
      content: [],
    });
    const server = defineMCP().tool("plain", { handler: () => failure });
    expect(await server.callTool("plain", {})).toEqual(toolSuccess(failure));
  });
});
