import { describe, expect, it } from "vitest";

import { noticeState, readBoardReply } from "../../playgrounds/nuxt-noticeboard/app/lib/reply.ts";

const result = { resultType: "complete", content: [{ type: "text", text: "Café" }] };
const reply = { jsonrpc: "2.0", id: "notice", result };
const notification = {
  jsonrpc: "2.0",
  method: "notifications/progress",
  params: { progress: 1, progressToken: "review" },
};

function stream(...messages: object[]) {
  const events = messages.map((message) => `data: ${JSON.stringify(message)}\r\n\r\n`);
  const bytes = new TextEncoder().encode(": keepalive\r\n\r\n" + events.join(""));
  const split = bytes.indexOf(0xc3) + 1;
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } },
  );
}

describe("noticeboard MCP client", () => {
  it("reads the same reply as JSON or after notifications and split UTF-8", async () => {
    await expect(readBoardReply(Response.json(reply), "notice")).resolves.toEqual(result);
    await expect(readBoardReply(stream(notification, reply), "notice")).resolves.toEqual(result);
  });

  it("does not accept unrelated, malformed or missing replies", async () => {
    for (const response of [
      Response.json(reply),
      stream(reply),
      stream(notification),
      stream({ ...reply, id: "other", error: { code: -32602, message: "Unknown task" } }),
      new Response("not JSON"),
    ]) {
      await expect(readBoardReply(response, "other")).rejects.toThrow(/reply/i);
    }
  });

  it("distinguishes immediate submission from publication and follows only the matching task", () => {
    const published = { ...result, structuredContent: { published: true } };
    expect(noticeState(result)).toEqual({ status: "submitted" });
    expect(noticeState(published)).toEqual({ status: "published" });
    const task = { resultType: "task", taskId: "review", status: "working", pollIntervalMs: 2000 };
    expect(noticeState(task)).toEqual({
      status: "working",
      taskId: "review",
      pollIntervalMs: 2000,
    });
    const done = { ...task, resultType: "complete", status: "completed", result: published };
    expect(noticeState(done, "review")).toEqual({ status: "published" });
    expect(noticeState({ ...done, result: { ...result, isError: true } }, "review")).toEqual({
      status: "declined",
    });
    expect(() => noticeState(done, "other")).toThrow(/task/i);
    expect(() => noticeState({ ...done, result: {} }, "review")).toThrow(/task/i);
  });

  it("reports matching protocol errors over either transport", async () => {
    const error = {
      jsonrpc: "2.0",
      id: "notice",
      error: { code: -32602, message: "Unknown task" },
    };
    for (const response of [Response.json(error, { status: 400 }), stream(notification, error)]) {
      await expect(readBoardReply(response, "notice")).rejects.toMatchObject(error.error);
    }
  });
});
