import { defineResource } from "h3-mcp-tools";

export default defineResource({
  name: "Changelog",
  uri: "notes?view=latest",
  handler: ({ uri }) => [{ uri, text: "Latest" }],
});
