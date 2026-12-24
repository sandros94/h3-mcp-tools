import { MCPRequestError } from "h3-mcp-tools";
import type { H3Event } from "nitro";
import { useDatabase } from "nitro/database";

export const LIFETIME = 24 * 60 * 60 * 1000;

// The browser session never grants an MCP client access, even to its own tasks.
export async function requireClient(event: H3Event) {
  const key = event.req.headers.get("x-board-key");
  if (key) {
    const { rows } = await useDatabase().sql<{ rows: { id: string }[] }>`
      SELECT id FROM clients WHERE digest = ${keyDigest(key)}
    `;
    if (rows[0]) return rows[0].id;
  }
  throw new MCPRequestError(403, "An active noticeboard client key is required", { status: 403 });
}

export function taskTimes(taskId: string, createdAt: number, updatedAt: number) {
  return {
    taskId,
    createdAt: new Date(createdAt).toISOString(),
    lastUpdatedAt: new Date(updatedAt).toISOString(),
    ttlMs: LIFETIME,
    pollIntervalMs: 5000,
  };
}
