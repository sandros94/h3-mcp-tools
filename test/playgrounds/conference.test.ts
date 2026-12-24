import { describe, expect, it, vi } from "vitest";

const talk = { id: "intro", title: "Getting started", room: "Main", start: "10:00" };

async function loadProgram(track: string) {
  vi.resetModules();
  vi.doMock("../../playgrounds/h3-conference/data/program.json", () => ({
    default: { title: "Conference", talks: [{ ...talk, track }] },
  }));
  return (await import("../../playgrounds/h3-conference/src/program.ts")).program;
}

describe("conference track identifiers", () => {
  it("uses the same slug in search and resource reads", async () => {
    const track = "ai-ml-2";
    const program = await loadProgram(track);
    const talks = [{ ...talk, track }];
    expect(await program.callTool("search", { track })).toMatchObject({ structuredContent: talks });
    const result = await program.readResource(`conference://program/talks?track=${track}`);
    expect.assert(result.resultType === "complete");
    expect(JSON.parse(result.contents[0]!.text!)).toEqual(talks);
  });

  it.each(["ai/ml", "AI", "ai ml", "ai--ml", "-ai", "ai-"])(
    "rejects %s before advertising the track",
    async (track) => {
      await expect(loadProgram(track)).rejects.toThrow(/track slug/i);
    },
  );
});
