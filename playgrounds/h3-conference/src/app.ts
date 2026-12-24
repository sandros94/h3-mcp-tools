import { H3, HTTPError, serve } from "h3";
import { defineMCP } from "h3-mcp-tools";
import { skills } from "h3-mcp-tools/exts";

import { agenda } from "./agenda.ts";
import { program } from "./program.ts";
import { title } from "./talks.ts";

const conference = defineMCP({
  serverInfo: { name: "conference", version: "1.0.0", title },
  instructions:
    "Find talks with program.search, then pass their IDs to agenda to check for clashes.",
})
  .use((call, event, next) => {
    console.info(event.req.method, event.url.pathname, call.name);
    return next();
  })
  .register(
    skills({
      "plan-my-day": {
        description: "Build a personal conference itinerary around interests and availability.",
        body: `Ask which topics matter most, when the attendee can be there and which breaks to keep free.

Use program.search to find talks. Compare tracks before choosing. Use the returned IDs and venue times, not guesses.

Send the shortlisted IDs to agenda. If talks overlap, let the attendee choose. If the client can't show the form, ask in chat and retry with one ID per time slot.

Show the confirmed times, rooms and titles in order. Explain how each talk fits the attendee's goals and point out any free slots.`,
      },
    }),
  )
  .mount("program", program)
  .tool("agenda", agenda)
  .freeze();

const app = new H3();
app.all("/mcp", conference.endpoint);

app.get("/schedule", async (event) => {
  const track = event.url.searchParams.get("track") ?? undefined;
  const result = await conference.callTool("program.search", { track }, { event });
  if (result.resultType === "input_required") throw new Error("Search needs more input");
  if (result.isError) throw HTTPError.status(400, "Invalid track");
  return result.structuredContent;
});

serve(app);
