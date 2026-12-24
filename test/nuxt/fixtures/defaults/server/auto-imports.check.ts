import type * as core from "h3-mcp-tools";
import type * as nitro from "h3-mcp-tools/nitro";
import { expectTypeOf } from "vitest";

expectTypeOf(defineMCPConfig).toEqualTypeOf<typeof nitro.defineMCPConfig>();
expectTypeOf(defineMCPPlugin).toEqualTypeOf<typeof core.defineMCPPlugin>();
expectTypeOf(defineTool).toEqualTypeOf<typeof core.defineTool>();
expectTypeOf(definePrompt).toEqualTypeOf<typeof core.definePrompt>();
expectTypeOf(defineResource).toEqualTypeOf<typeof core.defineResource>();
expectTypeOf(defineResourceTemplate).toEqualTypeOf<typeof core.defineResourceTemplate>();
expectTypeOf(toolResult).toEqualTypeOf<typeof core.toolResult>();
expectTypeOf(toolSuccess).toEqualTypeOf<typeof core.toolSuccess>();
expectTypeOf(toolFailure).toEqualTypeOf<typeof core.toolFailure>();
expectTypeOf(promptMessage).toEqualTypeOf<typeof core.promptMessage>();
expectTypeOf(withProgress).toEqualTypeOf<typeof core.withProgress>();
expectTypeOf(inputRequired).toEqualTypeOf<typeof core.inputRequired>();

// @ts-expect-error Extensions require an explicit import.
expectTypeOf(tasks).toBeFunction();
// @ts-expect-error The generic text helper is not a global.
text("hello");
