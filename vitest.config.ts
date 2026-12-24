import { configDefaults, defineConfig } from "vitest/config";

const NITRO_FIXTURE = ["test/nitro/*.e2e.test.ts", "test/nitro/fixtures/app/*.e2e.test.ts"];
const NUXT_FIXTURE = ["test/nuxt/*.e2e.test.ts", "test/nuxt/fixtures/app/app/*.e2e.test.ts"];

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "h3-mcp-tools",
          include: ["test/**/*.test.ts"],
          exclude: [...configDefaults.exclude, ...NITRO_FIXTURE, ...NUXT_FIXTURE, "test/*/.tmp/**"],
        },
      },
      {
        test: {
          name: "nitro-fixture",
          include: NITRO_FIXTURE,
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
      {
        test: {
          name: "nuxt-fixture",
          include: NUXT_FIXTURE,
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
    ],
    coverage: {
      include: ["src/**"],
    },
  },
});
