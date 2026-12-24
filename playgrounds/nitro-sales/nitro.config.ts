import mcp from "h3-mcp-tools/nitro";
import { defineConfig } from "nitro";

export default defineConfig({
  serverDir: "./server",
  preset: "node-server",
  builder: "rolldown",
  experimental: { database: true, tasks: true },
  scheduledTasks: { "*/5 * * * * *": ["sales"] },

  modules: [mcp],
  mcp: {
    serverInfo: { name: "sales", version: "1" },
    instructions: "Compare monthly sales in one currency at a time. Amounts are in cents.",
  },
});
