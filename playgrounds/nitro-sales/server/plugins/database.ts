import { definePlugin } from "nitro";
import { useDatabase } from "nitro/database";

export default definePlugin(async () => {
  await useDatabase().exec(/* sql */ `
    CREATE TABLE IF NOT EXISTS reports (
      taskId TEXT PRIMARY KEY,
      createdAt TEXT NOT NULL,
      lastUpdatedAt TEXT NOT NULL,
      state TEXT NOT NULL,
      status TEXT GENERATED ALWAYS AS (json_extract(state, '$.status'))
    );
    CREATE INDEX IF NOT EXISTS reportsByStatus ON reports (status, createdAt);
    CREATE INDEX IF NOT EXISTS reportsByDate ON reports (createdAt);
  `);
});
