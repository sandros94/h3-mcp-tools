import { defineTool, withProgress } from "h3-mcp-tools";
import { z } from "zod";

export default defineTool({
  validate: {
    input: z.object({ id: z.string().meta({ "x-mcp-header": "issue" }).transform(Number) }),
    output: z.number(),
  },
  handler(call) {
    return withProgress(async (progress) => {
      await progress?.({ progress: 1 });
      return call.arguments.id;
    });
  },
});
