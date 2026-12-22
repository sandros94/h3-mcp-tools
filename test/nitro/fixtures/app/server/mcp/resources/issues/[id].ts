import { defineResourceTemplate } from "h3-mcp-tools";

export default defineResourceTemplate({
  name: "Issue",
  handler: ({ uri, params }) => [{ uri, text: params.id! }],
});
