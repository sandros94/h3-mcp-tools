import type { MCPPlugin } from "h3-mcp-tools";

export default ((server) =>
  server.resource("status", {
    name: "Status",
    handler: ({ uri }) => [{ uri, text: "Online" }],
  })) satisfies MCPPlugin;
