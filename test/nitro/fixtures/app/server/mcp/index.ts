import { skills } from "h3-mcp-tools/exts";
import { defineMCPConfig } from "h3-mcp-tools/nitro";

export default defineMCPConfig({
  serverInfo: { name: "tracker", version: "1" },
  resourceBaseURI: "repo://tracker/",
  plugins: [
    skills({
      triage: { description: "Triage issues", body: "Use issues.lookup to read the issue." },
    }),
  ],
  listTools(tools, event) {
    return event.req.headers.has("x-list") ? tools : [];
  },
});
