import { EventSourceParserStream } from "eventsource-parser/stream";

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readMessage(response: Response): Promise<unknown> {
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (type === "application/json") return response.json();
  if (type !== "text/event-stream" || !response.body) return;

  const events = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream());
  for await (const { data } of events) {
    if (!data) continue;
    const message: unknown = JSON.parse(data);
    // Notifications belong to this POST, not to the subsequent review task.
    if (
      object(message) &&
      message.jsonrpc === "2.0" &&
      typeof message.method === "string" &&
      !("id" in message)
    )
      continue;
    return message;
  }
}

export class BoardReplyError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export async function readBoardReply(response: Response, id: string) {
  const invalid = "Couldn't read the board's reply. Check with the operator before resubmitting.";
  const message = await readMessage(response).catch((cause) => {
    throw new Error(invalid, { cause });
  });
  if (!object(message) || message.jsonrpc !== "2.0" || message.id !== id || "method" in message)
    throw new Error(invalid);

  const { result, error } = message;
  if (
    error !== undefined &&
    result === undefined &&
    object(error) &&
    typeof error.message === "string" &&
    typeof error.code === "number" &&
    Number.isInteger(error.code)
  )
    throw new BoardReplyError(error.code, error.message);
  if (
    !response.ok ||
    error !== undefined ||
    !object(result) ||
    (result.resultType !== "complete" && result.resultType !== "task")
  )
    throw new Error(invalid);
  if (result.isError === true) {
    const first = Array.isArray(result.content) && result.content[0];
    throw new Error(
      object(first) && typeof first.text === "string"
        ? first.text
        : "The board couldn't accept this notice. Check with the operator.",
    );
  }
  return result;
}

// A tools/call reply can finish immediately. A tasks/get reply describes the saved task.
export function noticeState(reply: Record<string, unknown>, expectedTaskId?: string) {
  const immediate = expectedTaskId === undefined && reply.resultType === "complete";
  if (!immediate) {
    const { taskId, status, pollIntervalMs } = reply;
    if (
      typeof taskId !== "string" ||
      !taskId ||
      (expectedTaskId === undefined
        ? reply.resultType !== "task"
        : reply.resultType !== "complete" || taskId !== expectedTaskId)
    )
      throw new Error("Couldn't match the task. Check with the operator.");
    if (status === "working")
      return {
        status,
        taskId,
        pollIntervalMs:
          typeof pollIntervalMs === "number" && pollIntervalMs > 0 ? pollIntervalMs : 5000,
      } as const;
    if (status === "cancelled") return { status } as const;
    if (status !== "completed") throw new Error("Couldn't read the task. Check again.");
  }

  const result = immediate ? reply : reply.result;
  if (!object(result) || result.resultType !== "complete" || !Array.isArray(result.content))
    throw new Error("Couldn't read the task result. Check with the operator.");
  if (result.isError === true) return { status: "declined" } as const;
  const data = result.structuredContent;
  return { status: object(data) && data.published === true ? "published" : "submitted" } as const;
}
