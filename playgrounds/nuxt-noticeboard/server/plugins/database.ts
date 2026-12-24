import { definePlugin } from "nitro";
import { useDatabase } from "nitro/database";

export default definePlugin(async () => {
  await useDatabase().exec(/* sql */ `
    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      digest TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS notices (
      taskId TEXT PRIMARY KEY,
      clientId TEXT NOT NULL REFERENCES clients(id),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      expiresAt INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','published','declined','cancelled')),
      removed INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS byExpiry ON notices(expiresAt);
    CREATE TRIGGER IF NOT EXISTS cancelPending AFTER UPDATE OF digest ON clients
    WHEN NEW.digest IS NULL BEGIN
      UPDATE notices SET status = 'cancelled', updatedAt = unixepoch() * 1000
        WHERE clientId = NEW.id AND status = 'pending';
    END;
  `);
});
