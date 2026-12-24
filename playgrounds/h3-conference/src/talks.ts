import * as v from "valibot";

import program from "../data/program.json" with { type: "json" };

export const Talk = v.object({
  id: v.pipe(v.string(), v.nonEmpty()),
  title: v.string(),
  track: v.pipe(
    v.string(),
    v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use a lowercase track slug such as ai-ml"),
  ),
  room: v.string(),
  // Each room has one-hour slots in venue time.
  start: v.pipe(v.string(), v.regex(/^(?:[01]\d|2[0-3]):00$/)),
});
export type Talk = v.InferOutput<typeof Talk>;

export const { title, talks } = v.parse(
  v.object({
    title: v.string(),
    talks: v.pipe(
      v.array(Talk),
      v.nonEmpty(),
      v.check(
        (items) => new Set(items.map((talk) => talk.id)).size === items.length,
        "Talk IDs must be unique",
      ),
    ),
  }),
  program,
);
