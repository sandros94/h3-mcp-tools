import { skills } from "h3-mcp-tools/exts";

export default defineMCPConfig({
  serverInfo: { name: "tracker", version: "1" },
  plugins: [skills({ triage: { description: "Triage issues", body: "Check the issue status." } })],
});
