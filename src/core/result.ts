import { isContentBlock } from "./content.ts";
import { checkedResult, requireClientExtension, tasksId } from "./extensions.ts";
import type { MCPProtocolResult } from "./extensions.ts";
import type { ContentBlock } from "./prompt.ts";
import type { InputRequired } from "./round.ts";
import { MCPToolError } from "./tool.ts";

/** A tool content block. Only embedded prompt resources require a MIME type. */
export type MCPContent = ContentBlock;

/** Completed operations include server metadata when the server declares it. */
export interface MCPResult {
  readonly resultType: "complete";
  readonly _meta?: Readonly<Record<string, unknown>>;
}

/** A tool may report an execution failure without failing the RPC request. */
export type MCPToolResult<T = unknown> = MCPResult & { readonly content: readonly MCPContent[] } & (
    | { readonly isError: true; readonly structuredContent?: never }
    | { readonly isError?: false; readonly structuredContent?: T }
  );

/** Build a text block for a tool or prompt. */
export function text(value: string) {
  return { type: "text", text: value } as const;
}

/** Custom content can accompany a tool's structured output. */
export interface MCPResultContent<T> {
  readonly structuredContent: T;
  readonly content?: readonly MCPContent[];
}

type ContentOnly = { readonly content: readonly MCPContent[] };

/** Only toolResult creates an explicit result. Objects with similar keys are ordinary data. */
export class ExplicitToolResult<T> {
  readonly #value: MCPResultContent<T>;
  constructor(value: MCPResultContent<T>) {
    this.#value = value;
  }
  get value(): MCPResultContent<T> {
    return this.#value;
  }
  static isResult(value: unknown): value is ExplicitToolResult<unknown> {
    return typeof value === "object" && value !== null && #value in value;
  }
}

/** Return custom content from a tool. The server still validates the structured output.
 * @example return toolResult({ content: [text("Build complete")] })
 */
export function toolResult<T>(value: MCPResultContent<T>): ExplicitToolResult<T>;
export function toolResult(value: ContentOnly): ExplicitToolResult<undefined>;
export function toolResult(
  value: MCPResultContent<unknown> | ContentOnly,
): ExplicitToolResult<unknown> {
  return new ExplicitToolResult(
    "structuredContent" in value ? value : { structuredContent: undefined, content: value.content },
  );
}

type Success<T> = MCPResult & {
  readonly structuredContent: T;
  readonly content: readonly MCPContent[];
  readonly isError?: false;
};

export function structuredResult<T>(
  data: T,
  content?: readonly MCPContent[],
  name?: string,
): Success<T> {
  if (content !== undefined) assertContent(content);
  const serialized = JSON.stringify(data, (_key, value: unknown) => {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new TypeError("Expected finite numbers in structured tool content");
    return value;
  });
  if (serialized === undefined)
    throw new TypeError(
      name === undefined
        ? "Expected structured content"
        : `Tool ${name} returned no structured content`,
    );
  return {
    resultType: "complete",
    structuredContent: data,
    content: content ?? [text(serialized)],
  };
}

/** Build a plain result for storage or an extension, using already validated data.
 * In a tool handler, return the value itself or use `toolResult` instead.
 * @example toolSuccess({ count: 2 }, [text("Two matches")])
 */
export function toolSuccess<const T>(data: T, content?: readonly MCPContent[]): Success<T> {
  return structuredResult(data, content);
}

/** Build a completed tool failure for storage or an extension. Pass only a public message. */
export function toolFailure(message: string) {
  return { resultType: "complete", isError: true, content: [text(message)] } as const;
}

export function explicitResult(
  { structuredContent, content }: MCPResultContent<unknown>,
  name?: string,
): MCPToolResult {
  if (structuredContent === undefined && content !== undefined) {
    assertContent(content);
    return { resultType: "complete", content };
  }
  return structuredResult(structuredContent, content, name);
}

export type ToolOutcome = MCPToolResult | ExplicitToolResult<unknown> | MCPToolError;

export function toToolResult(result: ToolOutcome): MCPToolResult {
  if (MCPToolError.isMCPToolError(result)) return toolFailure(result.message);
  if (ExplicitToolResult.isResult(result)) return explicitResult(result.value);
  assertContent(result.content);
  return result;
}

function assertContent(content: readonly MCPContent[]): void {
  if (!Array.isArray(content)) throw new TypeError("Expected an array of tool content blocks");
  for (const block of content) {
    if (!isContentBlock(block, "tool")) throw new TypeError("Invalid tool content block");
  }
}

// An extension bypasses the output schema, even when that schema accepts unknown inputs.
declare const extension: unique symbol;
export type NonExtension =
  | (object & { readonly [extension]?: never })
  | string
  | number
  | boolean
  | bigint
  | symbol
  | null
  | undefined;

// Emitted declarations erase the type of #run. Keep its payload in the instance type.
declare const payload: unique symbol;

/** A negotiated alternative to the tool's normal result, created only by extensionResult(). */
export class MCPExtensionResult<T extends MCPProtocolResult> {
  declare readonly [extension]: true;
  declare readonly [payload]: T;
  readonly #run: () => T | Promise<T>;
  readonly id: string;
  constructor(id: string, run: () => T | Promise<T>) {
    this.id = id;
    this.#run = run;
  }

  static isResult(value: unknown): value is MCPExtensionResult<MCPProtocolResult> {
    return typeof value === "object" && value !== null && #run in value;
  }

  static async run(
    value: MCPExtensionResult<MCPProtocolResult>,
    installed: ReadonlyMap<string, unknown>,
    capabilities?: Readonly<Record<string, unknown>>,
  ) {
    if (!installed.has(value.id))
      throw new TypeError(`MCP extension ${value.id} is not registered`);
    requireClientExtension(capabilities, value.id);
    const result = checkedResult(await value.#run());
    if (result.resultType === "task" && value.id !== tasksId)
      throw new TypeError("The task result type is reserved for the Tasks extension");
    if (result.resultType === "complete" || result.resultType === "input_required")
      throw new TypeError(`Expected a distinct resultType for ${value.id}`);
    return result;
  }
}

/** Select deferred work for a negotiated extension, after middleware and before any progress.
 * @example return extensionResult("com.example/jobs", async () => ({resultType: "job", id: await enqueue()}))
 */
export function extensionResult<const T extends MCPProtocolResult>(
  id: string,
  run: () => T | Promise<T>,
): MCPExtensionResult<T> {
  return new MCPExtensionResult(id, run);
}

/** Report increasing progress only when the caller supplied a token or a native listener. */
export interface MCPProgress {
  readonly progress: number;
  readonly total?: number;
  readonly message?: string;
}

/** Await each update before reporting the next one. */
export type MCPReportProgress = (update: MCPProgress) => Promise<void>;

/** Final tool work selected by the handler and middleware, not an intermediate input request. */
export class MCPToolWork<T> {
  declare readonly [payload]: T;
  readonly #run: (progress: MCPReportProgress | undefined) => T;

  constructor(run: (progress: MCPReportProgress | undefined) => T) {
    this.#run = run;
  }

  static isWork(value: unknown): value is MCPToolWork<unknown> {
    return typeof value === "object" && value !== null && #run in value;
  }

  static run<T>(work: MCPToolWork<T>, progress: MCPReportProgress | undefined): T {
    return work.#run(progress);
  }
}

/**
 * Return final work after deciding whether to request input. Only the work returned by the
 * outermost middleware runs. The first update commits HTTP 200. Without a progress token
 * or native listener the work still runs, with `progress` set to `undefined`.
 * @example
 * return withProgress(async (progress) => {
 *   const rows = await loadRows(call.signal);
 *   await progress?.({ progress: 1, total: 2 });
 *   return summarize(rows);
 * });
 */
export function withProgress<const T>(
  run: (
    progress: MCPReportProgress | undefined,
  ) => T &
    (Extract<
      Awaited<T>,
      InputRequired | MCPToolWork<unknown> | MCPExtensionResult<MCPProtocolResult>
    > extends never
      ? unknown
      : never),
): MCPToolWork<T> {
  return new MCPToolWork<T>(run);
}
