export default defineNuxtConfig({
  compatibilityDate: "2026-11-01",
  devtools: { enabled: false },
  modules: ["h3-route-tools/nuxt", "h3-mcp-tools/nuxt"],
  mcp: {
    route: "/rpc",
    dir: "ai/context",
    base: "tracker",
    autoImports: ["defineMCPConfig", "defineTool", "toolResult"],
  },
  routeTools: { openapi: { document: { info: { title: "Tracker", version: "1" } } } },
});
