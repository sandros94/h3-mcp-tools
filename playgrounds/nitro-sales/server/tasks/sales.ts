import { useDatabase } from "nitro/database";
import { defineTask } from "nitro/task";

import { State, transition, TTL_MS } from "#server/utils/reports.ts";
import { readBestMonths } from "#server/utils/sales.ts";

// Nitro runs one copy of this task at a time in this process. Leave work queued until
// the result commits so an interrupted scan runs again after a restart.
export default defineTask({
  async run() {
    const db = useDatabase();
    await db.sql`DELETE FROM reports WHERE createdAt <= ${new Date(Date.now() - TTL_MS).toISOString()}`;
    const { rows } = await db.sql<{ rows: { taskId: string; state: string }[] }> /* sql */ `
      SELECT taskId, state FROM reports WHERE status = 'working' ORDER BY createdAt LIMIT 1
    `;
    const job = rows[0];
    if (!job) return {};

    const state = State.parse(JSON.parse(job.state));
    if (state.status !== "working") return {};

    let choices;
    try {
      choices = await readBestMonths(state.query);
    } catch (error) {
      console.error("Could not read the sales ledger", error);
      await transition(job.taskId, "working", {
        status: "completed",
        outcome: "Could not read the sales ledger.",
      });
      return {};
    }

    if (choices.length > 1 && state.canAsk) {
      await transition(job.taskId, "working", { status: "input_required", choices });
    } else {
      const outcome =
        choices.length > 1
          ? "Specify EUR or USD to compare sales in one currency."
          : (choices[0] ?? "No sales matched that year and currency.");
      await transition(job.taskId, "working", { status: "completed", outcome });
    }

    return {};
  },
});
