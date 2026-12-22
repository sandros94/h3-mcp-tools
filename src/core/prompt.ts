import type { H3Event } from "h3";

import { text } from "./result.ts";
import type { InputRequired, MCPRound } from "./round.ts";

/** The key in the prompt's arguments supplies the argument name. */
export interface MCPPromptArgument {
  readonly title?: string;
  readonly description?: string;
  readonly required?: boolean;
}

/** A prompt invocation with the registered name and the supplied string arguments. */
export interface MCPPromptCall<TArguments = Readonly<Record<string, string>>> extends MCPRound {
  readonly name: string;
  readonly arguments: TArguments;
  readonly signal: AbortSignal;
}

/** Completion can run before the caller has supplied even the required arguments. */
export interface MCPPromptCompletionCall<TArgument extends string = string> {
  readonly name: string;
  readonly argument: { readonly name: TArgument; readonly value: string };
  readonly context?: { readonly arguments?: Readonly<Partial<Record<TArgument, string>>> };
  readonly signal: AbortSignal;
}

/** Return up to 100 suggestions for the current argument. */
export interface MCPPromptCompletion {
  readonly values: readonly string[];
  readonly total?: number;
  readonly hasMore?: boolean;
}

/** A user or assistant message with one MCP content block. */
export interface MCPPromptMessage {
  readonly role: "user" | "assistant";
  readonly content: {
    readonly annotations?: {
      readonly audience?: readonly MCPPromptMessage["role"][];
      readonly priority?: number;
      readonly lastModified?: string;
    };
    readonly _meta?: Readonly<Record<string, unknown>>;
  } & (
    | { readonly type: "text"; readonly text: string }
    | { readonly type: "image"; readonly data: string; readonly mimeType: string }
    | { readonly type: "audio"; readonly data: string; readonly mimeType: string }
    | (Metadata & {
        readonly type: "resource_link";
        readonly name: string;
        readonly uri: string;
        readonly mimeType?: string;
        readonly size?: number;
      })
    | {
        readonly type: "resource";
        readonly resource: {
          readonly uri: string;
          readonly mimeType?: string;
          readonly _meta?: Readonly<Record<string, unknown>>;
        } & ({ readonly text: string } | { readonly blob: string });
      }
  );
}

/** Build a prompt message from a string or any MCP content block.
 * @example promptMessage("user", "Summarize this issue.")
 */
export function promptMessage(
  role: MCPPromptMessage["role"],
  content: string | MCPPromptMessage["content"],
): MCPPromptMessage {
  return { role, content: typeof content === "string" ? text(content) : content };
}

/** A reusable prompt registered by name. */
export type MCPPromptDefinition<
  TArguments extends Descriptors | undefined = undefined,
  TReturn extends Messages = Messages,
> = Metadata & {
  /** Replace the file-derived name. An explicit registration key takes precedence. */
  readonly name?: string;
  readonly middleware?: readonly ((
    call: Call<NoInfer<TArguments>>,
    event: H3Event,
    next: () => Promise<unknown>,
  ) => unknown)[];
  readonly handler: (call: Call<NoInfer<TArguments>>, event: H3Event) => TReturn;
} & (TArguments extends Descriptors
    ? {
        readonly arguments: TArguments;
        readonly complete?: (
          call: MCPPromptCompletionCall<keyof NoInfer<TArguments> & string>,
          event: H3Event,
        ) => MCPPromptCompletion | Promise<MCPPromptCompletion>;
      }
    : { readonly arguments?: undefined; readonly complete?: never });

/**
 * Infer the handler's string arguments from their descriptors without registering the prompt.
 * @example
 * const summarize = definePrompt({
 *   arguments: { issue: { required: true } },
 *   handler: ({ arguments: args }) => [
 *     { role: "user", content: { type: "text", text: `Summarize ${args.issue}` } },
 *   ],
 * });
 */
/* @__NO_SIDE_EFFECTS__ */
export function definePrompt<
  const TArguments extends Descriptors | undefined = undefined,
  const TReturn extends Messages = Messages,
>(definition: MCPPromptDefinition<TArguments, TReturn>): MCPPromptDefinition<TArguments, TReturn> {
  return definition;
}

interface Metadata {
  readonly title?: string;
  readonly description?: string;
  readonly icons?: readonly {
    readonly src: string;
    readonly mimeType?: string;
    readonly sizes?: readonly string[];
    readonly theme?: "light" | "dark";
  }[];
  readonly _meta?: Readonly<Record<string, unknown>>;
}

type PromptReturn = readonly MCPPromptMessage[] | InputRequired;
type Messages = PromptReturn | Promise<PromptReturn>;
type Descriptors = Readonly<Record<string, MCPPromptArgument>>;
type Call<TArguments> = MCPPromptCall<
  TArguments extends Descriptors
    ? {
        [K in keyof TArguments as TArguments[K] extends { required: true } ? K : never]: string;
      } & {
        [K in keyof TArguments as TArguments[K] extends { required: true } ? never : K]?: string;
      }
    : Record<string, never>
>;
