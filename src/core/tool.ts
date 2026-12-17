import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { H3Event } from "h3";

import type { MCPSchema } from "./schema.ts";

/** One invocation with the registered name, checked arguments and cancellation signal. */
export interface MCPToolCall<TArguments = unknown> {
  readonly name: string;
  readonly arguments: TArguments;
  readonly signal: AbortSignal;
}

/** The handler receives the input schema's output and returns the output schema's input. */
export interface MCPToolValidate {
  readonly input?: MCPSchema;
  readonly output?: MCPSchema;
}

/** A reusable tool. Registration supplies its name. */
export type MCPToolDefinition<
  TValidate extends MCPToolValidate | undefined = undefined,
  TReturn extends ToolReturn<TValidate> = ToolReturn<TValidate>,
> = {
  readonly title?: string;
  readonly description?: string;
  readonly icons?: readonly {
    readonly src: string;
    readonly mimeType?: string;
    readonly sizes?: readonly string[];
    readonly theme?: "light" | "dark";
  }[];
  readonly annotations?: {
    readonly title?: string;
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
  };
  readonly _meta?: Readonly<Record<string, unknown>>;
  readonly middleware?: readonly ((
    call: Call<NoInfer<TValidate>>,
    event: H3Event,
    next: () => Promise<unknown>,
  ) => unknown)[];
  readonly handler: (call: Call<NoInfer<TValidate>>, event: H3Event) => TReturn;
} & (TValidate extends MCPToolValidate
  ? { readonly validate: TValidate & ObjectInput<TValidate> }
  : { readonly validate?: undefined });

/**
 * Type a tool without registering it, converting its schemas or invoking its handler.
 * @example
 * const lookup = defineTool({
 *   validate: { input: z.object({ id: z.string().transform(Number) }) },
 *   handler: (call, event) => findIssue(event, call.arguments.id, call.signal),
 * });
 */
/* @__NO_SIDE_EFFECTS__ */
export function defineTool<
  TValidate extends MCPToolValidate | undefined = undefined,
  const TReturn extends ToolReturn<TValidate> = ToolReturn<TValidate>,
>(definition: MCPToolDefinition<TValidate, TReturn>): MCPToolDefinition<TValidate, TReturn> {
  return definition;
}

// Reject schemas that cannot accept an object. A transform can still produce any handler argument.
type NonObject =
  | string
  | number
  | boolean
  | bigint
  | symbol
  | null
  | undefined
  | readonly unknown[];
type ObjectInput<TValidate> = TValidate extends { input: infer TSchema extends MCPSchema }
  ? StandardSchemaV1.InferInput<TSchema> extends NonObject
    ? { input: never }
    : unknown
  : unknown;

type Call<TValidate> = MCPToolCall<
  TValidate extends { input: infer TSchema extends MCPSchema }
    ? StandardSchemaV1.InferOutput<TSchema>
    : Record<string, never>
>;

type ToolReturn<TValidate> = TValidate extends { output: infer TSchema extends MCPSchema }
  ? StandardSchemaV1.InferInput<TSchema> | Promise<StandardSchemaV1.InferInput<TSchema>>
  : unknown;
