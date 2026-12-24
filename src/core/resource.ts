import type { H3Event } from "h3";

import type {
  MCPPromptCompletion,
  MCPPromptCompletionCall,
  MCPPromptDefinition,
} from "./prompt.ts";
import type { MCPResult } from "./result.ts";
import type { InputRequired, MCPRound } from "./round.ts";

/** A concrete read. Template variables are decoded once, after matching the URI. */
export interface MCPResourceCall<Key extends string = string> extends MCPRound {
  readonly name: string;
  readonly uri: string;
  readonly params: Readonly<Record<Key, string>>;
  readonly signal: AbortSignal;
}

/** Text or Base64-encoded binary data belonging to a resource. */
export type MCPResourceContent = {
  readonly uri: string;
  readonly mimeType?: string;
  readonly _meta?: Readonly<Record<string, unknown>>;
} & (
  | { readonly text: string; readonly blob?: never }
  | { readonly blob: string; readonly text?: never }
);

export interface MCPResourceResult extends MCPResult {
  readonly contents: readonly MCPResourceContent[];
  readonly ttlMs: number;
  readonly cacheScope: "private" | "public";
}

/** Register by URI. An absolute key takes precedence over baseURI. */
export interface MCPResourceDefinition<Key extends string = string> extends Pick<
  MCPPromptDefinition,
  "title" | "description" | "icons" | "_meta"
> {
  readonly name: string;
  /** Replace the Nitro filename with a URI or a template such as `issues?id={id}`. Explicit registration keys take precedence. */
  readonly uri?: string;
  readonly baseURI?: string;
  readonly mimeType?: string;
  readonly middleware?: readonly ((
    call: MCPResourceCall<Key>,
    event: H3Event,
    next: () => Promise<unknown>,
  ) => unknown)[];
  readonly handler: (
    call: MCPResourceCall<Key>,
    event: H3Event,
  ) => ResourceReturn | Promise<ResourceReturn>;
}

const missing = Symbol("missing resource");

/** A missing resource reported by {@link resourceNotFound}. */
export interface MCPResourceNotFound {
  readonly [missing]: true;
}

const notFound: MCPResourceNotFound = Object.freeze({ [missing]: true as const });
type ResourceReturn = readonly MCPResourceContent[] | InputRequired | MCPResourceNotFound;

/** Report that the requested URI does not exist. Returning an empty array is still a success.
 * @example
 * if (!file) return resourceNotFound();
 */
function resourceNotFound(): MCPResourceNotFound {
  return notFound;
}

export { resourceNotFound };

/** Reusable resource template with optional argument suggestions. */
export interface MCPResourceTemplateDefinition<
  Key extends string = string,
> extends MCPResourceDefinition<Key> {
  readonly complete?: (
    call: MCPPromptCompletionCall<Key>,
    event: H3Event,
  ) => MCPPromptCompletion | Promise<MCPPromptCompletion>;
}

/** Describe a resource without binding it to one URI. */
export function defineResource<const T extends MCPResourceDefinition>(definition: T): T {
  return definition;
}

/** Describe a resource whose registration path contains named segments. */
export function defineResourceTemplate<const T extends MCPResourceTemplateDefinition>(
  definition: T,
): T {
  return definition;
}
