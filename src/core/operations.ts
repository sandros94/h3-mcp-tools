import { H3Event, toRequest } from "h3";
import { checkSchema } from "h3-route-tools/internal";

import { isContentBlock } from "./content.ts";
import type { MCPProtocolResult } from "./extensions.ts";
import type { MCPPromptCall, MCPPromptDefinition, MCPPromptMessage } from "./prompt.ts";
import { isObject, MCPProtocolError } from "./protocol.ts";
import type { MCPResourceCall } from "./resource.ts";
import {
  ExplicitToolResult,
  MCPExtensionResult,
  MCPToolWork,
  explicitResult,
  structuredResult,
  text,
  toolFailure,
} from "./result.ts";
import type { MCPProgress, MCPToolResult } from "./result.ts";
import { InputRequired, readRound } from "./round.ts";
import type { MCPInputRequired, MCPRound } from "./round.ts";
import type { ToolSchema } from "./tool-schema.ts";
import { MCPToolError } from "./tool.ts";
import type { MCPToolCall } from "./tool.ts";

/** A native call can reuse the caller's event without reading its request body. */
export interface MCPCallOptions extends MCPRound {
  readonly event?: H3Event;
  readonly signal?: AbortSignal;
  readonly onProgress?: (update: MCPProgress) => void | Promise<void>;
}

/** Middleware runs on native and HTTP operations after checking inputs. */
export type MCPOperationMiddleware = (
  call: MCPToolCall | MCPPromptCall | MCPResourceCall,
  event: H3Event,
  next: () => Promise<unknown>,
) => unknown;

export interface Invocation {
  round: MCPRound;
  event: H3Event;
  signal: AbortSignal;
  onProgress?: MCPCallOptions["onProgress"];
}

export interface Executable<C> {
  middleware?: readonly ((call: C, event: H3Event, next: () => Promise<unknown>) => unknown)[];
  handler: (call: C, event: H3Event) => unknown;
}

export function nativeCall(options: MCPCallOptions = {}): Invocation {
  const event =
    options.event ?? new H3Event(toRequest("/", { method: "POST", signal: options.signal }));
  const signal =
    options.signal && options.event
      ? AbortSignal.any([options.signal, event.req.signal])
      : event.req.signal;
  signal.throwIfAborted();
  const { requestState, inputResponses, clientCapabilities } = options;
  const round = readRound({ requestState, inputResponses }, clientCapabilities);
  return { event, signal, round, onProgress: options.onProgress };
}

/** HTTP and native calls use this same validation, execution and result boundary. */
export async function executeTool(
  name: string,
  args: unknown,
  tool: Executable<MCPToolCall> & { schema: ToolSchema },
  invocation: Invocation,
  extensions: ReadonlyMap<string, unknown>,
): Promise<MCPToolResult | MCPInputRequired | MCPProtocolResult> {
  const { signal, event } = invocation;
  const { schema } = tool;
  signal.throwIfAborted();
  if (!isObject(args)) return toolFailure("Expected an object of tool arguments");
  let input: unknown = args;
  if (schema.input) {
    const checked = await checkSchema(schema.input, args);
    if (checked.kind === "exception") throw checked.cause;
    if (checked.kind === "issues") return toolFailure("Invalid tool arguments");
    input = checked.value;
  } else if (Object.keys(args).length) {
    return toolFailure("This tool takes no arguments");
  }

  let result: unknown;
  try {
    result = await invoke(tool, { ...invocation.round, name, arguments: input, signal }, event);
    const interim = InputRequired.read(result, invocation.round);
    if (interim) return interim;
    if (MCPExtensionResult.isResult(result)) {
      const outcome = await MCPExtensionResult.run(
        result,
        extensions,
        invocation.round.clientCapabilities,
      );
      signal.throwIfAborted();
      return outcome;
    }
    if (MCPToolWork.isWork(result)) result = await finishTool(result, invocation);
  } catch (error) {
    if (!MCPToolError.isMCPToolError(error)) throw error;
    result = error;
  }
  signal.throwIfAborted();
  if (MCPToolError.isMCPToolError(result)) return toolFailure(result.message);
  const explicit = ExplicitToolResult.isResult(result) ? result.value : undefined;
  if (!schema.output) {
    if (explicit) return explicitResult(explicit, name);
    if (typeof result === "string" || result === undefined)
      return { resultType: "complete", content: result === undefined ? [] : [text(result)] };
    return structuredResult(result, undefined, name);
  }

  const checked = await checkSchema(schema.output, explicit ? explicit.structuredContent : result);
  if (checked.kind === "exception") throw checked.cause;
  if (checked.kind === "issues")
    throw new TypeError(`Invalid output from tool ${name}`, { cause: checked.issues });
  return structuredResult(checked.value, explicit?.content, name);
}

export async function executePrompt(
  name: string,
  args: Record<string, string>,
  prompt: Executable<MCPPromptCall> &
    Pick<MCPPromptDefinition<Record<string, { required?: boolean }>>, "arguments" | "description">,
  invocation: Invocation,
): Promise<
  | MCPInputRequired
  | {
      resultType: "complete";
      description?: string;
      messages: readonly MCPPromptMessage[];
    }
> {
  const descriptors = prompt.arguments ?? {};
  if (
    !isObject(args) ||
    Object.entries(args).some(
      ([key, value]) => !Object.hasOwn(descriptors, key) || typeof value !== "string",
    ) ||
    Object.entries(descriptors).some(
      ([key, option]) => option.required && !Object.hasOwn(args, key),
    )
  )
    throw new MCPProtocolError("params");
  const messages = await invoke(
    prompt,
    { ...invocation.round, name, arguments: args, signal: invocation.signal },
    invocation.event,
  );
  const interim = InputRequired.read(messages, invocation.round);
  if (interim) return interim;
  if (!Array.isArray(messages)) throw new TypeError(`Invalid messages from prompt ${name}`);
  for (const message of messages) {
    if (
      !isObject(message) ||
      (message.role !== "user" && message.role !== "assistant") ||
      !isContentBlock(message.content, "prompt")
    )
      throw new TypeError(`Invalid message from prompt ${name}`);
  }
  return { resultType: "complete", description: prompt.description, messages };
}

export async function invoke<C extends { signal: AbortSignal }>(
  operation: Executable<C>,
  call: C,
  event: H3Event,
): Promise<unknown> {
  async function run(index: number): Promise<unknown> {
    call.signal.throwIfAborted();
    const layer = operation.middleware?.[index];
    if (!layer) return operation.handler(call, event);
    let pending: Promise<unknown> | undefined;
    const next = () => (pending ??= run(index + 1));
    const value = await layer(call, event, next);
    return value === undefined ? next() : value;
  }
  const result = await run(0);
  call.signal.throwIfAborted();
  return result;
}

async function finishTool(
  work: MCPToolWork<unknown>,
  { signal, onProgress }: Invocation,
): Promise<unknown> {
  let active = true;
  let previous = -Infinity;
  async function progress(update: MCPProgress) {
    signal.throwIfAborted();
    if (!active) throw new Error("This tool call has completed");
    if (!Number.isFinite(update.progress) || update.progress <= previous)
      throw new RangeError("Progress must increase");
    previous = update.progress;
    await onProgress?.(update);
  }
  try {
    const result = await MCPToolWork.run(work, onProgress ? progress : undefined);
    if (
      InputRequired.isInputRequired(result) ||
      MCPToolWork.isWork(result) ||
      MCPExtensionResult.isResult(result)
    )
      throw new TypeError(
        "Decide whether to request input before withProgress and return a final tool result from it",
      );
    return result;
  } finally {
    active = false;
  }
}
