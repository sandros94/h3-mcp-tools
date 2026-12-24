import { toStandardJsonSchema } from "@valibot/to-json-schema";
import { defineMCP, definePrompt, defineTool, promptMessage } from "h3-mcp-tools";
import * as v from "valibot";

import { Talk, talks } from "./talks.ts";

const tracks = [...new Set(talks.map((talk) => talk.track))];

const search = defineTool({
  description: "List talks in venue time. Optionally filter by track.",
  annotations: { readOnlyHint: true },
  validate: {
    input: {
      schema: v.strictObject({
        track: v.optional(v.pipe(v.string(), v.trim(), v.nonEmpty(), v.toLowerCase())),
      }),
      jsonSchema: {
        type: "object",
        properties: { track: { type: "string", pattern: "\\S" } },
        additionalProperties: false,
      },
    },
    output: toStandardJsonSchema(v.array(Talk)),
  },
  handler: ({ arguments: { track } }) => (track ? byTrack(track) : talks),
});

const recommend = definePrompt({
  description: "Choose a session for a newcomer to a track.",
  arguments: { track: { required: true } },
  complete: ({ argument }) => suggestTracks(argument.value),
  handler: ({ arguments: { track } }) => [
    promptMessage(
      "user",
      `I'm new to ${track}. Use program.search to recommend a talk and explain what I'll learn.`,
    ),
  ],
});

export const program = defineMCP({ resourceBaseURI: "conference://program/" })
  .tool("search", search)
  .prompt("recommend", recommend)
  .resource("tracks", {
    name: "Conference tracks",
    mimeType: "application/json",
    handler: ({ uri }) => [{ uri, mimeType: "application/json", text: JSON.stringify(tracks) }],
  })
  .resourceTemplate("talks?track={track}", {
    name: "Talks by track",
    mimeType: "application/json",
    complete: ({ argument }) => suggestTracks(argument.value),
    handler: ({ uri, params }) => [
      { uri, mimeType: "application/json", text: JSON.stringify(byTrack(params.track)) },
    ],
  });

function byTrack(track: string): Talk[] {
  return talks.filter((talk) => talk.track === track);
}

function suggestTracks(prefix: string) {
  const query = prefix.toLowerCase();
  const matches = tracks.filter((track) => track.startsWith(query));

  return { values: matches.slice(0, 100), total: matches.length, hasMore: matches.length > 100 };
}
