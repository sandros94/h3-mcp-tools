import { defineTool, supportsElicitation } from "h3-mcp-tools";
import { task } from "h3-mcp-tools/exts";

import { enqueue } from "#server/utils/reports.ts";
import { BestMonth, SalesQuery } from "#server/utils/sales.ts";

export default defineTool({
  name: "sales.bestMonth",
  description:
    "Find the month with the most sales revenue in a year. Specify a currency for mixed ledgers.",
  validate: { input: SalesQuery, output: BestMonth },
  handler({ arguments: query, clientCapabilities }) {
    return task(() => enqueue(query, supportsElicitation(clientCapabilities, "form")));
  },
});
