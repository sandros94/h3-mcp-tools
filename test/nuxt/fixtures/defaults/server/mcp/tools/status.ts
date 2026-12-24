export default defineTool({
  handler: (_call, event) => withProgress(() => ({ path: event.url.pathname })),
});
