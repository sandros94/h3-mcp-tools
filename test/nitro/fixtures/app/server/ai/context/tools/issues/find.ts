import { defineTool } from "h3-mcp-tools";

export default defineTool({
  name: "search",
  handler: ({ name }) => name,
});
