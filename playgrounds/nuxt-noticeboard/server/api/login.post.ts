import { z } from "zod";

export default defineEndpoint({
  method: "POST",
  validate: { body: z.object({ password: z.string() }) },

  handler: async (event) => signIn(event, (await event.validated.body()).password),
});
