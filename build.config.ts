import { mkdirSync, writeFileSync } from "node:fs";

import { Ajv2020 } from "ajv/dist/2020.js";
import standalone from "ajv/dist/standalone/index.js";
import { defineBuildConfig } from "obuild/config";
import { build } from "rolldown";

// Compile the dialect once for both builds and stubs. Workers cannot generate code at runtime.
const compiler = new Ajv2020({ code: { source: true }, validateFormats: false });
const dialect = compiler.getSchema("https://json-schema.org/draft/2020-12/schema");
if (!dialect) throw new Error("Missing JSON Schema 2020-12 meta-schema");
mkdirSync(".generated", { recursive: true });
// Bundle Ajv's CommonJS helpers here too. A workspace stub runs without the package bundle.
writeFileSync(".generated/standalone.cjs", standalone.default(compiler, dialect));
await build({
  input: "./.generated/standalone.cjs",
  platform: "neutral",
  output: { file: ".generated/dialect.mjs", format: "esm" },
});

export default defineBuildConfig({
  entries: [
    {
      type: "bundle",
      input: [
        "./src/core/index.ts",
        "./src/core/exts.ts",
        "./src/nitro/index.ts",
        "./src/nuxt/index.ts",
      ],
      rolldown: {
        platform: "neutral",
        external: [/^@nuxt\//, /^h3-mcp-tools(\/|$)/, /^nitro(\/|$)/, /^node:/],
      },
    },
  ],
});
