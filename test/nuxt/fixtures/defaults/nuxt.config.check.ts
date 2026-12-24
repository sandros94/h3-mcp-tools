import type { NuxtConfig } from "nuxt/schema";

export const explicitImports: NuxtConfig["mcp"] = {
  autoImports: false,
  // @ts-expect-error Runtime plugins belong in server/mcp/index.ts.
  plugins: [],
};
