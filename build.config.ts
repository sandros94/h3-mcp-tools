import { defineBuildConfig } from "obuild/config";

export default defineBuildConfig({
  entries: [
    {
      type: "bundle",
      input: ["./src/core/index.ts"],
      rolldown: {
        platform: "neutral",
        external: [/^h3-mcp-tools(\/|$)/, /^node:/],
      },
    },
  ],
});
