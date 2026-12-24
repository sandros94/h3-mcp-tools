import { defineResourceTemplate } from "h3-mcp-tools";

export default defineResourceTemplate({
  name: "Draft revision",
  uri: "repo://editor/drafts/:id?revision={rev}",
  handler: ({ uri, params }) => [{ uri, text: JSON.stringify(params) }],
});
