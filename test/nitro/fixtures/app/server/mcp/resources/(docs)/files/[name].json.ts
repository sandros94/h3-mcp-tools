import { defineResourceTemplate } from "h3-mcp-tools";

export default defineResourceTemplate({
  name: "Report",
  handler: ({ uri, params }) => [{ uri, text: params.name! }],
});
