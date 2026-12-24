import { useDatabase } from "nitro/database";
import { HTTPError } from "nitro/h3";
import { z } from "zod";

export default defineEndpoint({
  method: "POST",
  validate: {
    body: z.object({ taskId: z.uuid(), action: z.enum(["publish", "decline", "remove"]) }),
  },

  middleware: [requireOperator],

  handler: async (event) => {
    const { taskId, action } = await event.validated.body();
    const now = Date.now();
    const db = useDatabase();
    // Taking a notice down doesn't change the completed task's original result.
    const { rows } =
      action === "remove"
        ? await db.sql`UPDATE notices SET removed = 1
          WHERE taskId = ${taskId} AND status = 'published' AND removed = 0 AND expiresAt > ${now} RETURNING taskId`
        : await db.sql`UPDATE notices SET status = ${action === "publish" ? "published" : "declined"}, updatedAt = ${now}
          WHERE taskId = ${taskId} AND status = 'pending' AND expiresAt > ${now} RETURNING taskId`;
    if (!rows?.length) throw HTTPError.status(409, "This notice changed or expired");
    return { taskId };
  },
});
