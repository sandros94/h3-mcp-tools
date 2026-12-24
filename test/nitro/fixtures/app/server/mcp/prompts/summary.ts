import { definePrompt } from "h3-mcp-tools";

export default definePrompt({
  handler: (_call, event) => [
    { role: "user", content: { type: "text", text: event.url.pathname } },
  ],
});
