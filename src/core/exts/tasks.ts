import type { H3Event } from "h3";

import type { MCPElicitation } from "../elicitation.ts";
import { requireClientExtension, tasksId as id } from "../extensions.ts";
import type { MCPExtensionCall } from "../extensions.ts";
import { defineMCPPlugin } from "../mcp.ts";
import type { MCPPlugin } from "../mcp.ts";
import { assertErrorCode, MCPRequestError } from "../protocol.ts";
import { extensionResult, toToolResult } from "../result.ts";
import type { MCPExtensionResult, MCPToolResult, ToolOutcome } from "../result.ts";
import { assertElicitationModes, assertInputRequests, readInputResponses } from "../round.ts";
import type { MCPInputResponse } from "../round.ts";

type Awaitable<T> = T | Promise<T>;

/** The publicly visible metadata of a durably created task. Times are ISO 8601 strings. */
export interface MCPTask {
  readonly taskId: string;
  readonly status: "working" | "completed" | "failed" | "input_required" | "cancelled";
  readonly statusMessage?: string;
  readonly createdAt: string;
  readonly lastUpdatedAt: string;
  readonly ttlMs: number | null;
  readonly pollIntervalMs?: number;
}

/** A task's public state. T describes the finished tool's structured output.
 * A tool failure with `isError` is still a completed call. Only protocol errors use `failed`.
 */
export type MCPTaskDetails<T = unknown> = TaskDetails<MCPToolResult<T>>;

type TaskDetails<R> = MCPTask &
  (
    | { readonly status: "working" | "cancelled" }
    | { readonly status: "completed"; readonly result: R }
    | {
        readonly status: "failed";
        readonly error: { code: number; message: string; data?: unknown };
      }
    | {
        readonly status: "input_required";
        readonly inputRequests: Readonly<Record<string, MCPElicitation>>;
      }
  );

/** The application must check the caller's access to this task on every request. */
export interface MCPTaskCall {
  readonly taskId: string;
  readonly signal: AbortSignal;
}

/** Provide a polling backend. Return undefined from get for unknown tasks. Mutations may return false for unknown tasks. */
export interface MCPTasksOptions {
  /** A completed task accepts a plain result, `toolResult(...)` or an `MCPToolError` value. Validate the output before saving it. */
  readonly get: (
    call: MCPTaskCall,
    event: H3Event,
  ) => Awaitable<TaskDetails<ToolOutcome> | undefined>;
  readonly update: (
    call: MCPTaskCall & { readonly inputResponses: Readonly<Record<string, MCPInputResponse>> },
    event: H3Event,
  ) => Awaitable<void | false>;
  readonly cancel: (call: MCPTaskCall, event: H3Event) => Awaitable<void | false>;
}

/** Return from a tool handler. Creation runs only if selected and negotiated. Resolve once get can find the task. */
export function task(
  create: () => Awaitable<MCPTask>,
): MCPExtensionResult<MCPTask & { resultType: "task" }> {
  return extensionResult(id, async () => ({
    resultType: "task" as const,
    ...metadata(await create()),
  }));
}

/** Serve tasks/get, tasks/update and tasks/cancel for application-owned tasks. Does not schedule work. */
export const tasks: (options: MCPTasksOptions) => MCPPlugin = /* @__PURE__ */ defineMCPPlugin(
  (host, options: MCPTasksOptions) =>
    host
      .extension(id, {
        methods: {
          "tasks/get": {
            nameParam: "taskId",
            async handler(call, event) {
              const target = targetTask(call);
              const details = await options.get(target, event);
              if (!details) throw new MCPRequestError(-32602, "Unknown task");
              if (details.taskId !== target.taskId)
                throw new TypeError("Task ID does not match the requested task");
              const base = { resultType: "complete", ...metadata(details) };
              switch (details.status) {
                case "completed":
                  return { ...base, result: toToolResult(details.result) };
                case "failed":
                  assertErrorCode(details.error.code, details.error.data);
                  return {
                    ...base,
                    error: {
                      code: details.error.code,
                      message: details.error.message,
                      data: details.error.data,
                    },
                  };
                case "input_required":
                  assertInputRequests(details.inputRequests);
                  assertElicitationModes(details.inputRequests, call.clientCapabilities);
                  return { ...base, inputRequests: details.inputRequests };
                default:
                  return base;
              }
            },
          },
          "tasks/update": {
            nameParam: "taskId",
            async handler(call, event) {
              const target = targetTask(call);
              const inputResponses = readInputResponses(call.params.inputResponses);
              if ((await options.update({ ...target, inputResponses }, event)) === false)
                throw new MCPRequestError(-32602, "Unknown task");
              return { resultType: "complete" };
            },
          },
          "tasks/cancel": {
            nameParam: "taskId",
            async handler(call, event) {
              if ((await options.cancel(targetTask(call), event)) === false)
                throw new MCPRequestError(-32602, "Unknown task");
              return { resultType: "complete" };
            },
          },
        },
      })
      .useProtocol(({ method, params, clientCapabilities }) => {
        const { notifications } = params;
        if (
          method === "subscriptions/listen" &&
          notifications &&
          typeof notifications === "object" &&
          Object.hasOwn(notifications, "taskIds")
        )
          requireClientExtension(clientCapabilities, id);
      }),
);

function targetTask(call: MCPExtensionCall): MCPTaskCall {
  requireClientExtension(call.clientCapabilities, id);
  const { taskId } = call.params;
  if (typeof taskId !== "string" || !taskId)
    throw new MCPRequestError(-32602, "Expected a task ID");
  return { taskId, signal: call.signal };
}

// A backend record can contain private fields. Only project the task metadata onto the wire.
function metadata({
  taskId,
  status,
  statusMessage,
  createdAt,
  lastUpdatedAt,
  ttlMs,
  pollIntervalMs,
}: MCPTask): MCPTask {
  if (
    typeof taskId !== "string" ||
    !taskId ||
    !["working", "input_required", "completed", "failed", "cancelled"].includes(status) ||
    !isTimestamp(createdAt) ||
    !isTimestamp(lastUpdatedAt) ||
    (ttlMs !== null && (!Number.isInteger(ttlMs) || ttlMs < 0)) ||
    (pollIntervalMs !== undefined && (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 0))
  )
    throw new TypeError("Invalid task metadata");
  return { taskId, status, statusMessage, createdAt, lastUpdatedAt, ttlMs, pollIntervalMs };
}

function isTimestamp(value: string): boolean {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    return false;

  // Date.parse rolls dates such as February 30 into the next month.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().startsWith(day);
}
