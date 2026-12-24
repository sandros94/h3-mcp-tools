import { tasks } from "h3-mcp-tools/exts";
import type { H3Event } from "nitro";
import { useDatabase } from "nitro/database";

interface Review {
  status: "pending" | "cancelled" | "declined" | "published";
  createdAt: number;
  updatedAt: number;
}

async function review(taskId: string, event: H3Event) {
  const clientId = await requireClient(event);
  const { rows } = await useDatabase().sql<{ rows: Review[] }>`
    SELECT status, createdAt, updatedAt FROM notices
    WHERE clientId = ${clientId} AND taskId = ${taskId} AND expiresAt > ${Date.now()}
  `;
  return rows[0];
}

export default tasks({
  async get({ taskId }, event) {
    const row = await review(taskId, event);
    if (!row) return;
    const times = taskTimes(taskId, row.createdAt, row.updatedAt);
    switch (row.status) {
      case "pending":
        return { ...times, status: "working", statusMessage: "Waiting for operator review" };
      case "cancelled":
        return { ...times, status: "cancelled" };
      case "declined":
        return {
          ...times,
          status: "completed",
          result: toolFailure("The operator declined this notice."),
        };
      case "published":
        return { ...times, status: "completed", result: toolSuccess({ published: true }) };
    }
  },
  // The operator decides in the review desk. The submitting client has no input request to answer.
  async update({ taskId }, event) {
    if (!(await review(taskId, event))) return false;
  },
  async cancel({ taskId }, event) {
    const clientId = await requireClient(event);
    const now = Date.now();
    const { rows } = await useDatabase().sql`
      UPDATE notices SET status = 'cancelled', updatedAt = ${now}
      WHERE taskId = ${taskId} AND clientId = ${clientId} AND status = 'pending' AND expiresAt > ${now}
      RETURNING taskId
    `;
    if (!rows?.length && !(await review(taskId, event))) return false;
  },
});
