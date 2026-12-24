import { supportsElicitation } from "./elicitation.ts";
import type { MCPElicitation } from "./elicitation.ts";
import { isObject, MCPProtocolError, object } from "./protocol.ts";
import { checkDocument } from "./tool-schema.ts";

/** An untrusted client answer. Check accepted values against the form you sent. */
export type MCPInputResponse =
  | { readonly action: "decline" | "cancel"; readonly content?: never }
  | {
      readonly action: "accept";
      readonly content?: Readonly<Record<string, string | number | boolean | readonly string[]>>;
    };

/** Each retry is a new invocation. Verify state integrity before using it for access or business logic. */
export interface MCPRound {
  readonly clientCapabilities?: Readonly<Record<string, unknown>>;
  readonly inputResponses?: Readonly<Record<string, MCPInputResponse>>;
  readonly requestState?: string;
}

type Requests = Readonly<Record<string, MCPElicitation>>;
/** Request another round with at least one elicitation or opaque state. */
export type MCPInputRequest =
  | { readonly inputRequests: Requests; readonly requestState?: string }
  | { readonly inputRequests?: Requests; readonly requestState: string };

/** A native caller receives this result without an automatic retry. */
export type MCPInputRequired = MCPInputRequest & { readonly resultType: "input_required" };

/** Distinguish an intentional intermediate result from ordinary tool data. */
export class InputRequired {
  readonly #input: MCPInputRequest;
  constructor(input: MCPInputRequest) {
    this.#input = input;
  }

  static isInputRequired(value: unknown): value is InputRequired {
    return typeof value === "object" && value !== null && #input in value;
  }

  static read(value: unknown, round: MCPRound): MCPInputRequired | undefined {
    if (!InputRequired.isInputRequired(value)) return;
    const { inputRequests, requestState } = value.#input;
    if (inputRequests) assertElicitationModes(inputRequests, round.clientCapabilities);
    return {
      resultType: "input_required",
      ...(requestState === undefined
        ? { inputRequests: inputRequests! }
        : { requestState, ...(inputRequests && { inputRequests }) }),
    };
  }
}

export function assertElicitationModes(
  requests: Requests,
  capabilities: MCPRound["clientCapabilities"],
): void {
  const modes = new Set(Object.values(requests).map(({ params }) => params.mode ?? "form"));
  for (const mode of modes) {
    if (!supportsElicitation(capabilities, mode))
      throw new MCPProtocolError("capability", {
        elicitation: Object.fromEntries([...modes].map((key) => [key, {}])),
      });
  }
}

/** Return an intermediate result instead of running the successful output validator.
 * Bind elicitations to the verified user. Protect any consequential requestState against tampering.
 */
export function inputRequired(input: MCPInputRequest): InputRequired {
  if (input.requestState !== undefined && typeof input.requestState !== "string")
    throw new TypeError("Expected string request state");
  assertInputRequests(input.inputRequests ?? {}, input.requestState !== undefined);
  return new InputRequired(input);
}

export function assertInputRequests(input: Requests, hasState = false): void {
  if (!isObject(input)) throw new TypeError("Expected an object of input requests");
  const requests = Object.values(input);
  if (!requests.length && !hasState) throw new TypeError("Expected input requests or state");
  for (const { method, params } of requests) {
    if (method !== "elicitation/create" || typeof params.message !== "string")
      throw new TypeError("Expected an elicitation request");
    if (params.mode === "url") {
      if (!URL.canParse(params.url)) throw new TypeError("Expected an absolute elicitation URL");
    } else if (
      (params.mode !== undefined && params.mode !== "form") ||
      params.requestedSchema.type !== "object" ||
      !isObject(params.requestedSchema.properties)
    ) {
      throw new TypeError("Expected an elicitation form");
    } else {
      checkDocument(params.requestedSchema, "elicitation schema");
    }
  }
}

/** Read only the retry fields. Never reuse input from a prior invocation. */
export function readRound(
  params: Record<string, unknown>,
  clientCapabilities?: MCPRound["clientCapabilities"],
): MCPRound {
  const { requestState, inputResponses } = params;
  if (requestState !== undefined && typeof requestState !== "string")
    throw new MCPProtocolError("params");
  return {
    clientCapabilities,
    requestState,
    inputResponses: inputResponses === undefined ? undefined : readInputResponses(inputResponses),
  };
}

/** Validate the shape of an extension's elicitation responses. Check the content against the original questions separately. */
export function readInputResponses(value: unknown): Readonly<Record<string, MCPInputResponse>> {
  const responses = object(value);
  for (const response of Object.values(responses)) {
    const { action, content } = object(response);
    if (action !== "accept" && action !== "decline" && action !== "cancel")
      throw new MCPProtocolError("params");
    if (
      content !== undefined &&
      (action !== "accept" ||
        !Object.values(object(content)).every(
          (value) =>
            typeof value === "boolean" ||
            typeof value === "number" ||
            typeof value === "string" ||
            (Array.isArray(value) && value.every((item) => typeof item === "string")),
        ))
    )
      throw new MCPProtocolError("params");
  }
  // SAFETY: Each response and its optional content was checked above.
  return responses as Readonly<Record<string, MCPInputResponse>>;
}
