import { defineResource } from "h3-mcp-tools";

export default defineResource({
  name: "Guide",
  handler: ({ uri }) => [{ uri, text: "Welcome" }],
});
