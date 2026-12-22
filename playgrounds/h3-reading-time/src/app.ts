import { H3, serve } from "h3";
import { defineMCPHandler, defineTool } from "h3-mcp-tools";
import { z } from "zod";

const readingTime = defineTool({
  description: "Estimate reading time for a draft, rounded up to whole minutes.",
  validate: {
    input: z.object({
      text: z.string().trim().min(1),
      wordsPerMinute: z.int().positive().default(200),
    }),
  },
  handler({ arguments: { text, wordsPerMinute } }) {
    const words = text.split(/\s+/).length;
    return { words, minutes: Math.ceil(words / wordsPerMinute) };
  },
});

const app = new H3();
app.all("/mcp", defineMCPHandler({ tools: { readingTime } }));

serve(app);
