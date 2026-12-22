import { definePrompt } from "h3-mcp-tools";

export default definePrompt({
  name: "triage",
  handler: ({ name }) => [{ role: "user", content: { type: "text", text: name } }],
});
