import type { NuxtConfig } from "nuxt/schema";

export const options: NuxtConfig["mcp"] = {
  // @ts-expect-error Extensions are explicit imports, not selectable server globals.
  autoImports: ["tasks"],
};
