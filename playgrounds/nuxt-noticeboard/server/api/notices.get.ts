import { useDatabase } from "nitro/database";

export default defineEndpoint({
  method: "GET",

  handler: async () => {
    const { rows } = await useDatabase().sql<{
      rows: { title: string; message: string; expiresAt: number }[];
    }>`
      SELECT title, message, expiresAt FROM notices
      WHERE status = 'published' AND removed = 0 AND expiresAt > ${Date.now()}
      ORDER BY updatedAt DESC
    `;
    return rows;
  },
});
