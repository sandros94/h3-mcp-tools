import { MCPRequestError } from "h3-mcp-tools";
import { task } from "h3-mcp-tools/exts";
import { useDatabase } from "nitro/database";
import { z } from "zod";

const Proposal = z.strictObject({
  title: z.string().trim().min(1).max(80),
  message: z.string().trim().min(1).max(400),
});

export default defineTool({
  description:
    "Request publication of a plain-text notice. A human must approve it. Notices expire 24 hours after submission.",
  validate: { input: Proposal },
  async handler({ arguments: { title, message } }, event) {
    const clientId = await requireClient(event);
    return task(async () => {
      const taskId = crypto.randomUUID();
      const now = Date.now();
      const db = useDatabase();
      await db.sql`DELETE FROM notices WHERE expiresAt <= ${now}`;
      const { rows } = await db.sql`
        INSERT INTO notices (taskId, clientId, title, message, createdAt, updatedAt, expiresAt)
        SELECT ${taskId}, id, ${title}, ${message}, ${now}, ${now}, ${now + LIFETIME}
        FROM clients WHERE id = ${clientId} AND digest IS NOT NULL RETURNING taskId
      `;
      if (!rows?.length) throw new MCPRequestError(403, "This key was revoked", { status: 403 });
      return {
        ...taskTimes(taskId, now, now),
        status: "working",
        statusMessage: "Waiting for operator review",
      };
    });
  },
});
