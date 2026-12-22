import { defineResourceTemplate } from "h3-mcp-tools";

export default defineResourceTemplate({
  name: "Lookup",
  uri: "repo://archive/issues?id={id}",
  handler: ({ uri, params }) => [{ uri, text: params.id! }],
});
