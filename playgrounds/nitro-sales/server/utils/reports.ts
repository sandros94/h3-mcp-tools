import type { MCPTask } from "h3-mcp-tools/exts";
import { useDatabase } from "nitro/database";
import { z } from "zod";

import { BestMonth, SalesQuery } from "./sales.ts";

export const TTL_MS = 24 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 5000;

export const State = z.discriminatedUnion("status", [
  z.object({ status: z.literal("working"), query: SalesQuery, canAsk: z.boolean() }),
  z.object({ status: z.literal("input_required"), choices: z.array(BestMonth) }),
  z.object({ status: z.literal("completed"), outcome: z.union([BestMonth, z.string()]) }),
  z.object({ status: z.literal("cancelled") }),
]);
export type State = z.infer<typeof State>;

export async function enqueue(query: SalesQuery, canAsk: boolean): Promise<MCPTask> {
  const taskId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const state: State = { status: "working", query, canAsk };
  await useDatabase().sql /* sql */ `
    INSERT INTO reports (taskId, createdAt, lastUpdatedAt, state)
    VALUES (${taskId}, ${createdAt}, ${createdAt}, ${JSON.stringify(state)})
  `;

  return {
    taskId,
    status: state.status,
    createdAt,
    lastUpdatedAt: createdAt,
    ttlMs: TTL_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
  };
}

/** A cancelled task must stay cancelled even if the worker has already started reading orders. */
export async function transition(
  taskId: string,
  from: "working" | "input_required",
  state: Exclude<State, { status: "working" }>,
) {
  await useDatabase().sql /* sql */ `
    UPDATE reports SET state = ${JSON.stringify(state)}, lastUpdatedAt = ${new Date().toISOString()}
    WHERE taskId = ${taskId} AND status = ${from}
  `;
}

export async function readReport(taskId: string) {
  const { rows } = await useDatabase().sql<{
    rows: { createdAt: string; lastUpdatedAt: string; state: string }[];
  }>`
    SELECT createdAt, lastUpdatedAt, state FROM reports
    WHERE taskId = ${taskId} AND createdAt > ${new Date(Date.now() - TTL_MS).toISOString()}
  `;
  const row = rows[0];
  if (!row) return;

  return {
    metadata: {
      taskId,
      createdAt: row.createdAt,
      lastUpdatedAt: row.lastUpdatedAt,
      ttlMs: TTL_MS,
      pollIntervalMs: POLL_INTERVAL_MS,
    },
    state: State.parse(JSON.parse(row.state)),
  };
}
