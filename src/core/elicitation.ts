import { isObject } from "./protocol.ts";
import type { MCPRound } from "./round.ts";

type Choices = readonly { readonly const: string; readonly title: string }[];

/** A field in an MCP form. Arrays are multi-select enums, not arbitrary JSON arrays. */
export type MCPElicitationField = {
  readonly title?: string;
  readonly description?: string;
} & (
  | {
      readonly type: "string";
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly format?: "email" | "uri" | "date" | "date-time";
      readonly enum?: readonly string[];
      readonly oneOf?: Choices;
      readonly default?: string;
    }
  | {
      readonly type: "number" | "integer";
      readonly minimum?: number;
      readonly maximum?: number;
      readonly default?: number;
    }
  | { readonly type: "boolean"; readonly default?: boolean }
  | {
      readonly type: "array";
      readonly minItems?: number;
      readonly maxItems?: number;
      readonly items:
        | { readonly type: "string"; readonly enum: readonly string[] }
        | { readonly anyOf: Choices };
      readonly default?: readonly string[];
    }
);

type Fields = Readonly<Record<string, MCPElicitationField>>;

/** A form collects non-sensitive fields. URL mode needs separate user verification. */
export interface MCPElicitation {
  readonly method: "elicitation/create";
  readonly params: { readonly message: string } & (
    | { readonly mode: "url"; readonly url: string }
    | {
        readonly mode?: "form";
        readonly requestedSchema: {
          readonly $schema?: string;
          readonly type: "object";
          readonly properties: Fields;
          readonly required?: readonly string[];
        };
      }
  );
}

/** Build one named request's value for `inputRequired` or a task's `inputRequests`.
 * Check accepted answers against the choices you offered.
 * @example elicitForm({ message: "Publish?", properties: { publish: { type: "boolean" } }, required: ["publish"] })
 */
export function elicitForm<const T extends Fields>({
  message,
  properties,
  required,
}: {
  readonly message: string;
  readonly properties: T;
  readonly required?: readonly (keyof NoInfer<T> & string)[];
}) {
  for (const key of required ?? []) {
    if (!Object.hasOwn(properties, key)) throw new TypeError(`Unknown required form field: ${key}`);
  }
  return {
    method: "elicitation/create",
    params: {
      message,
      requestedSchema: { type: "object", properties, ...(required && { required }) },
    },
  } as const satisfies MCPElicitation;
}

/** Ask the user to continue outside the client. Verify completion separately for the same user. */
export function elicitURL({ message, url }: { readonly message: string; readonly url: string }) {
  if (!URL.canParse(url)) throw new TypeError("Expected an absolute elicitation URL");
  return {
    method: "elicitation/create",
    params: { mode: "url", message, url },
  } as const satisfies MCPElicitation;
}

/** Check a single mode without raising a capability error. An empty elicitation object means form only. */
export function supportsElicitation(
  capabilities: MCPRound["clientCapabilities"],
  mode: "form" | "url",
): boolean {
  const offered = capabilities?.elicitation;
  return (
    isObject(offered) &&
    (isObject(offered[mode]) || (mode === "form" && Object.keys(offered).length === 0))
  );
}
