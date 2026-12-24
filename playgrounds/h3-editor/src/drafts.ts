import { readdir, readFile } from "node:fs/promises";

import type { H3Event } from "h3";
import { defineMCP, defineMCPPlugin, defineTool, withProgress } from "h3-mcp-tools";
import { join } from "pathe";

export const permissions = {
  "drafts:list": "List unpublished filenames.",
  "drafts:report": "Read filenames and word counts for unpublished drafts.",
};

interface DraftsOptions {
  directory: string;
  requireScope: (event: H3Event, scope: keyof typeof permissions) => void;
}

export const draftsPlugin = defineMCPPlugin((host, { directory, requireScope }: DraftsOptions) => {
  // Leave both tools discoverable so clients can request access on first use.
  const drafts = defineMCP();

  const list = defineTool({
    description: "List unpublished Markdown files.",
    annotations: { readOnlyHint: true },
    middleware: [(_call, event) => requireScope(event, "drafts:list")],
    handler: () => listDrafts(directory),
  });

  const report = defineTool({
    description: "Count words in each unpublished draft.",
    annotations: { readOnlyHint: true },
    middleware: [(_call, event) => requireScope(event, "drafts:report")],
    handler({ signal }) {
      return withProgress(async (progress) => {
        const files = await listDrafts(directory);
        const counts = [];
        for (const file of files) {
          const text = await readFile(join(directory, file), { encoding: "utf8", signal });
          const words = text.match(/\S+/g)?.length ?? 0;
          counts.push({ file, words });
          await progress?.({ progress: counts.length, total: files.length, message: file });
        }
        return counts;
      });
    },
  });

  return host.mount("drafts", drafts.tool("list", list).tool("report", report));
});

async function listDrafts(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort();
}
