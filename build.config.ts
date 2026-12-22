import { mkdirSync, writeFileSync } from "node:fs";

import { Ajv2020 } from "ajv/dist/2020.js";
import standalone from "ajv/dist/standalone/index.js";
import { defineBuildConfig } from "obuild/config";

// Compile the dialect once for both builds and stubs. Workers cannot generate code at runtime.
const compiler = new Ajv2020({ code: { source: true }, validateFormats: false });
const dialect = compiler.getSchema("https://json-schema.org/draft/2020-12/schema");
if (!dialect) throw new Error("Missing JSON Schema 2020-12 meta-schema");
mkdirSync(".cache", { recursive: true });
writeFileSync(".cache/dialect.cjs", standalone.default(compiler, dialect));

export default defineBuildConfig({
  entries: [
    {
      type: "bundle",
      input: ["./src/core/index.ts", "./src/core/exts.ts", "./src/nitro/index.ts"],
      rolldown: {
        platform: "neutral",
        external: [/^h3-mcp-tools(\/|$)/, /^nitro(\/|$)/, /^node:/],
      },
    },
  ],
});
