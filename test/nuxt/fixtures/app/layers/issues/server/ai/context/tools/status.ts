export default defineTool({
  handler: (_call, event) => toolResult({ structuredContent: { path: event.url.pathname } }),
});
