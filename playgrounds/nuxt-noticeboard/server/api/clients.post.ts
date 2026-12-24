import { randomBytes } from "node:crypto";

import { useDatabase } from "nitro/database";
import { HTTPError } from "nitro/h3";
import { z } from "zod";

export default defineEndpoint({
  method: "POST",
  validate: { body: z.object({ name: z.string().trim().min(1).max(48) }) },

  middleware: [requireOperator],

  handler: async (event) => {
    const { name } = await event.validated.body();
    const key = randomBytes(32).toString("base64url");
    const id = crypto.randomUUID();
    const { rows } = await useDatabase().sql /* sql */ `
      INSERT INTO clients (id, name, digest) VALUES (${id}, ${name}, ${keyDigest(key)})
      ON CONFLICT(name) DO NOTHING RETURNING id
    `;
    if (!rows?.length) throw HTTPError.status(409, "Choose another client name");
    return { id, key };
  },
});
