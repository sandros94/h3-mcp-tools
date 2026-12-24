import { useDatabase } from "nitro/database";

interface Notice {
  taskId: string;
  client: string;
  title: string;
  message: string;
  expiresAt: number;
  status: "pending" | "published" | "declined" | "cancelled" | "removed";
}

export default defineEndpoint({
  method: "GET",

  middleware: [requireOperator],

  handler: async () => {
    const db = useDatabase();
    const clients = await db.sql<{ rows: { id: string; name: string }[] }>`
      SELECT id, name FROM clients WHERE digest IS NOT NULL ORDER BY name
    `;
    const notices = await db.sql<{ rows: Notice[] }>`
      SELECT taskId, clients.name AS client, title, message, expiresAt,
        CASE WHEN removed THEN 'removed' ELSE status END AS status
      FROM notices JOIN clients ON clients.id = notices.clientId
      WHERE expiresAt > ${Date.now()} ORDER BY createdAt DESC
    `;
    return { clients: clients.rows, notices: notices.rows };
  },
});
