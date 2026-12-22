import { toStandardJsonSchema } from "@valibot/to-json-schema";
import {
  defineTool,
  elicitForm,
  inputRequired,
  MCPToolError,
  supportsElicitation,
  text,
  toolResult,
} from "h3-mcp-tools";
import * as v from "valibot";

import { Talk, talks } from "./talks.ts";

const byId = new Map(talks.map((talk) => [talk.id, talk]));

export const agenda = defineTool({
  description:
    "Build a chronological agenda from talk IDs. Ask which talks to keep if times overlap.",
  annotations: { readOnlyHint: true },
  validate: {
    input: toStandardJsonSchema(
      v.strictObject({
        ids: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(talks.length)),
      }),
    ),
    output: v.array(Talk),
  },
  handler({ arguments: { ids }, clientCapabilities, inputResponses }) {
    const requested = new Set<Talk>();
    for (const id of ids) {
      const talk = byId.get(id);
      if (!talk) return new MCPToolError("Unknown talk. Check the IDs with program.search.");
      if (requested.has(talk)) return new MCPToolError(`You selected ${id} twice.`);
      requested.add(talk);
    }

    const slots = [...Map.groupBy(requested, (talk) => talk.start)].sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const conflicts = slots.filter(([, options]) => options.length > 1);
    const answer = inputResponses?.agenda;
    if (conflicts.length && !answer) {
      if (supportsElicitation(clientCapabilities, "form")) return chooseTalks(conflicts);
      const choices = conflicts.map(
        ([start, options]) => `${start}: ${options.map((talk) => talk.id).join(", ")}`,
      );
      return new MCPToolError(`Choose one talk per time slot.\n${choices.join("\n")}`);
    }
    if (answer && answer.action !== "accept")
      return new MCPToolError("No agenda created. Choose one talk per time slot.");

    const selected: Talk[] = [];
    for (const [start, options] of slots) {
      const talk =
        options.length === 1
          ? options[0]
          : options.find(({ id }) => id === answer?.content?.[start]);
      if (!talk) return new MCPToolError(`Choose one of the selected talks at ${start}.`);
      selected.push(talk);
    }

    const lines = selected.map((talk) => `${talk.start} in ${talk.room}: ${talk.title}`);
    return toolResult({
      structuredContent: selected,
      content: [text(lines.join("\n"))],
    });
  },
});

function chooseTalks(conflicts: [string, Talk[]][]) {
  const properties = Object.fromEntries(
    conflicts.map(([start, options]) => [
      start,
      {
        type: "string" as const,
        title: start,
        oneOf: options.map(({ id, title, room }) => ({ const: id, title: `${title} (${room})` })),
      },
    ]),
  );
  return inputRequired({
    inputRequests: {
      agenda: elicitForm({
        message: "Some talks overlap. Which talk would you like to attend in each time slot?",
        properties,
        required: Object.keys(properties),
      }),
    },
  });
}
