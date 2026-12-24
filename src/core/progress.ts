import type { MCPProgress } from "./result.ts";

/** Each invocation has its own sequence, including extension requests with the same token. */
export function progressSequence() {
  let previous = -Infinity;
  return ({
    progress,
    total,
    message,
  }: {
    progress?: unknown;
    total?: unknown;
    message?: unknown;
  }): MCPProgress => {
    if (typeof progress !== "number" || !Number.isFinite(progress) || progress <= previous)
      throw new RangeError("Progress must increase");
    if (total !== undefined && (typeof total !== "number" || !Number.isFinite(total)))
      throw new TypeError("Expected a finite progress total");
    if (message !== undefined && typeof message !== "string")
      throw new TypeError("Expected a progress message string");
    previous = progress;
    return {
      progress,
      ...(total !== undefined && { total }),
      ...(message !== undefined && { message }),
    };
  };
}
