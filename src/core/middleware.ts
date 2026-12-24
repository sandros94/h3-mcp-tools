import type { H3Event } from "h3";

// Only next() supplies T. A layer can pass it through or choose a declared alternative.
export type Middleware<C, Replacement = never, Result = unknown> = <T extends Result>(
  call: C,
  event: H3Event,
  next: () => Promise<T>,
) => void | T | Replacement | Promise<void | T | Replacement>;

/** A global observer cannot supply a result. The enclosing chain keeps the original value. */
export function observer<C, R>(layer: Middleware<C, never, R>, snapshot: (value: unknown) => R) {
  return async (call: C, event: H3Event, next: () => Promise<unknown>): Promise<void> => {
    let observed: Promise<R> | undefined;
    const inspect = createNext(async () => snapshot(await next()));
    const returned = await layer(call, event, () => (observed = inspect()));
    if (returned !== undefined && (!observed || !Object.is(returned, await observed)))
      throw new TypeError(
        "Global MCP middleware cannot replace a result. Use operation-specific middleware instead.",
      );
  };
}

// A tool's raw value need not be serializable until its output schema has transformed it.
export function operationSnapshot(value: unknown) {
  try {
    return structuredClone(value);
  } catch (error) {
    if (error instanceof DOMException && error.name === "DataCloneError") return undefined;
    throw error;
  }
}

/** Run downstream once, even when middleware calls next() and then returns undefined. */
export function createNext<T>(run: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    if (!pending) {
      pending = run();
      // Middleware may wait before adopting or replacing this promise. Keep its rejection intact.
      void pending.catch(() => {});
    }
    return pending;
  };
}
