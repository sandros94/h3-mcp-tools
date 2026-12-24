<script setup lang="ts">
import { BoardReplyError, noticeState, readBoardReply } from "../lib/reply";

useSeoMeta({ title: "Submit a notice", robots: "noindex" });

const labels = {
  submitted: "Notice submitted",
  working: "Waiting for operator review",
  unavailable: "Request no longer available",
  cancelled: "Request cancelled",
  declined: "Notice declined",
  published: "Notice published",
} as const;

const controller = new AbortController();
const key = ref("");
const title = ref("");
const message = ref("");
const error = ref("");
const taskId = ref("");
const status = ref<keyof typeof labels>();
const busy = ref(false);
const waiting = computed(() => status.value === "working");
type Method = "tools/call" | "tasks/get" | "tasks/cancel";

// This page is an MCP client. It never uses the operator cookie, even in the same browser.
async function request(method: Method) {
  const version = "2026-07-28";
  const submit = method === "tools/call";
  const id = crypto.randomUUID();
  const response = await fetch("/mcp", {
    signal: controller.signal,
    method: "POST",
    credentials: "omit",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      "accept": "application/json, text/event-stream",
      "x-board-key": key.value,
      "mcp-method": method,
      "mcp-name": submit ? "propose" : taskId.value,
      "mcp-protocol-version": version,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...(submit
          ? { name: "propose", arguments: { title: title.value, message: message.value } }
          : { taskId: taskId.value }),
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {
            extensions: { "io.modelcontextprotocol/tasks": {} },
          },
        },
      },
    }),
  });
  if (response.status === 403)
    throw new BoardReplyError(403, "Check your client key or ask the operator for access.");
  return readBoardReply(response, id);
}

let timer: ReturnType<typeof setTimeout>;
onUnmounted(() => {
  controller.abort();
  clearTimeout(timer);
});

async function track(method: Method) {
  if (busy.value) return;
  clearTimeout(timer);
  busy.value = true;
  error.value = "";
  try {
    if (method === "tasks/cancel") await request(method);
    const submit = method === "tools/call";
    const reply = await request(submit ? method : "tasks/get");
    if (controller.signal.aborted) return;

    const state = noticeState(reply, submit ? undefined : taskId.value);
    status.value = state.status;
    if (state.status === "working") {
      taskId.value = state.taskId;
      timer = setTimeout(() => track("tasks/get"), state.pollIntervalMs);
    } else key.value = "";
  } catch (cause) {
    if (
      waiting.value &&
      cause instanceof BoardReplyError &&
      (cause.code === 403 || cause.code === -32602)
    ) {
      status.value = "unavailable";
      taskId.value = key.value = "";
    }
    error.value = cause instanceof Error ? cause.message : "Couldn't reach the board. Try again.";
  } finally {
    busy.value = false;
  }
}

function reset() {
  clearTimeout(timer);
  status.value = undefined;
  taskId.value = title.value = message.value = key.value = error.value = "";
}
</script>

<template>
  <div class="narrow">
    <h1>Submit a notice</h1>
    <p v-if="error" role="alert">{{ error }}</p>
    <form v-if="!status" method="post" class="panel" @submit.prevent="track('tools/call')">
      <p>
        An operator reviews each notice before it goes public. Notices expire 24 hours after
        submission.
      </p>
      <label
        >Client key<input
          v-model.trim="key"
          name="key"
          type="password"
          autocomplete="off"
          :disabled="busy"
          required
      /></label>
      <label
        >Title<input v-model.trim="title" name="title" :disabled="busy" required maxlength="80"
      /></label>
      <label
        >Message<textarea
          v-model.trim="message"
          name="message"
          :disabled="busy"
          required
          rows="5"
          maxlength="400"
        ></textarea>
      </label>
      <button :disabled="busy">{{ busy ? "Sending…" : "Send for review" }}</button>
    </form>
    <section v-else class="panel">
      <h2 role="status">{{ labels[status] }}</h2>
      <h3>{{ title }}</h3>
      <p class="message">{{ message }}</p>
      <p v-if="waiting">
        Keep this tab open to track the decision. Closing it won't cancel your request.
      </p>
      <div class="actions">
        <button v-if="waiting" :disabled="busy" class="quiet" @click="track('tasks/cancel')">
          Cancel request
        </button>
        <button v-if="waiting && error" :disabled="busy" @click="track('tasks/get')">
          Check again
        </button>
        <button v-if="!waiting || error" class="quiet" :disabled="busy" @click="reset">
          New notice
        </button>
      </div>
    </section>
  </div>
</template>
