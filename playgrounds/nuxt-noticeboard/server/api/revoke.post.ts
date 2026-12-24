import { useDatabase } from "nitro/database";
import { HTTPError } from "nitro/h3";
import { z } from "zod";

export default defineEndpoint({
  method: "POST",
  validate: { body: z.object({ id: z.uuid() }) },

  middleware: [requireOperator],

  handler: async (event) => {
    const { id } = await event.validated.body();
    const { rows } = await useDatabase().sql /* sql */ `
      UPDATE clients SET digest = NULL WHERE id = ${id} AND digest IS NOT NULL RETURNING id
    `;
    if (!rows?.length) throw HTTPError.status(409, "This key is no longer active");
    return { id };
  },
});
