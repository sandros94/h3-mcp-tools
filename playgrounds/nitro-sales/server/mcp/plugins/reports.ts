import { elicitForm, MCPRequestError, text, toolFailure, toolSuccess } from "h3-mcp-tools";
import { tasks } from "h3-mcp-tools/exts";

import { readReport, transition } from "#server/utils/reports.ts";

export default tasks({
  async get({ taskId }) {
    const report = await readReport(taskId);
    if (!report) return;

    const { metadata, state } = report;
    switch (state.status) {
      case "working":
      case "cancelled":
        return { ...metadata, status: state.status };
      case "input_required":
        return {
          ...metadata,
          status: state.status,
          inputRequests: {
            sales: elicitForm({
              message: "Sales span multiple currencies. Which currency should the report use?",
              properties: {
                currency: { type: "string", enum: state.choices.map(({ currency }) => currency) },
              },
              required: ["currency"],
            }),
          },
        };
      case "completed": {
        const { outcome } = state;
        return {
          ...metadata,
          status: state.status,
          result:
            typeof outcome === "string"
              ? toolFailure(outcome)
              : toolSuccess(outcome, [
                  text(
                    `${outcome.month}: ${outcome.totalCents} ${outcome.currency} cents from ${outcome.orders} orders.`,
                  ),
                ]),
        };
      }
    }
  },

  async update({ taskId, inputResponses }) {
    const report = await readReport(taskId);
    if (!report) return false;

    const answer = inputResponses.sales;
    if (report.state.status !== "input_required" || !answer) return;
    if (answer.action !== "accept") {
      await transition(taskId, "input_required", { status: "cancelled" });
      return;
    }

    const outcome = report.state.choices.find(
      ({ currency }) => currency === answer.content?.currency,
    );
    if (!outcome) throw new MCPRequestError(-32602, "Choose one of the offered currencies.");
    await transition(taskId, "input_required", { status: "completed", outcome });
  },

  async cancel({ taskId }) {
    const report = await readReport(taskId);
    if (!report) return false;
    const { status } = report.state;
    if (status === "working" || status === "input_required") {
      await transition(taskId, status, { status: "cancelled" });
    }
  },
});
