export default defineNuxtConfig({
  compatibilityDate: "2026-11-01",
  css: ["~/assets/main.css"],
  devtools: { enabled: false },
  modules: ["h3-mcp-tools/nuxt", "h3-route-tools/nuxt"],
  nitro: { preset: "node-server", experimental: { database: true } },
  mcp: {
    serverInfo: { name: "noticeboard", version: "1" },
    instructions: "Propose a notice for operator review. Only the operator can publish it.",
  },
});
