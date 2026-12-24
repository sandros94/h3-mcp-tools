import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { H3Event } from "h3";

import type { MCPProtocolResult } from "./extensions.ts";
import type { Middleware } from "./middleware.ts";
import type {
  ExplicitToolResult,
  MCPExtensionResult,
  MCPToolWork,
  NonExtension,
} from "./result.ts";
import type { InputRequired, MCPRound } from "./round.ts";
import type { MCPSchema, MCPSchemaDescriptor, SchemaInput, SchemaOutput } from "./schema.ts";

/**
 * A deliberate tool failure. Use a message safe to share with the caller and keep private details in `cause`.
 * Return it for middleware to observe through `next()`, or throw it for middleware to catch.
 * @example
 * throw new MCPToolError("Issue not found");
 */
export class MCPToolError extends Error {
  readonly #name = "MCPToolError";

  override get name(): string {
    return this.#name;
  }

  /** Distinguish a deliberate failure from ordinary data or an unexpected exception. */
  static isMCPToolError(value: unknown): value is MCPToolError {
    return typeof value === "object" && value !== null && #name in value;
  }

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
  }
}

/** One invocation with the registered name, checked arguments and cancellation signal. */
export interface MCPToolCall<TArguments = unknown> extends MCPRound {
  readonly name: string;
  readonly arguments: TArguments;
  readonly signal: AbortSignal;
}

/** The handler receives the input schema's output. Only successful returns must fit the output schema's input. */
export interface MCPToolValidate {
  /** Describe the raw arguments with a converter or `{ schema, jsonSchema }`. Omit for a tool with no arguments. */
  readonly input?: MCPSchema;
  /** Validate the final success. Publish a document only when a converter or explicit `jsonSchema` is available. */
  readonly output?: StandardSchemaV1 | MCPSchemaDescriptor;
}

/** A reusable tool registered by name. */
export type MCPToolDefinition<
  TValidate extends MCPToolValidate | undefined = undefined,
  TReturn extends ToolReturn<TValidate> = ToolReturn<TValidate>,
> = {
  /** Replace the file-derived name. An explicit registration key takes precedence. */
  readonly name?: string;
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
  readonly middleware?: readonly Middleware<
    Call<NoInfer<TValidate>>,
    NoInfer<ToolSelection<TValidate, TReturn>>
  >[];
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
type ObjectInput<TValidate> = TValidate extends { input: infer TSchema }
  ? SchemaInput<TSchema> extends NonObject
    ? { input: never }
    : unknown
  : unknown;

type Call<TValidate> = MCPToolCall<
  TValidate extends { input: infer TSchema } ? SchemaOutput<TSchema> : Record<string, never>
>;

type MaybePromise<T> = T | Promise<T>;
type Completed<T> = T | ExplicitToolResult<T> | MCPToolError;
type CheckedOutcome<S> =
  | Completed<SchemaInput<S>>
  | MCPToolWork<MaybePromise<Completed<SchemaInput<S>>>>;
type ToolSelection<V, R> =
  | Extract<Awaited<R>, MCPExtensionResult<MCPProtocolResult>>
  | InputRequired
  | MCPToolError
  | ((Awaited<R> | (V extends { output: infer S } ? CheckedOutcome<S> : never)) & NonExtension);
type ToolReturn<TValidate> = TValidate extends { output: infer S }
  ? MaybePromise<CheckedOutcome<S> | InputRequired | MCPExtensionResult<MCPProtocolResult>>
  : unknown;

/** Keep the handler's actual return type when checking which results middleware can select. */
export type ToolContract<V extends MCPToolValidate | undefined, R> = MCPToolDefinition<
  V,
  R & ToolReturn<V>
>;
