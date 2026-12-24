<script setup lang="ts">
useSeoMeta({ title: "Review desk", robots: "noindex" });

const loadDesk = () => $fetch("/api/desk");
const desk = ref<Awaited<ReturnType<typeof loadDesk>>>();
const inbox = computed(() => desk.value?.notices.filter((n) => n.status === "pending") ?? []);
const history = computed(() => desk.value?.notices.filter((n) => n.status !== "pending") ?? []);
const operatorKey = ref("");
const name = ref("");
const issued = ref<{ id: string; key: string }>();
const keyField = useTemplateRef("keyField");
const busy = ref(false);
const error = ref("");
const feedback = ref("");
const ready = ref(false);
const paused = useRefresh(async () => {
  if (desk.value && !busy.value) await refresh();
});

onMounted(async () => {
  await refresh();
  ready.value = true;
});

let revision = 0;
function clearDesk() {
  revision++;
  desk.value = undefined;
  issued.value = undefined;
  feedback.value = "";
  name.value = "";
}

async function refresh() {
  const request = ++revision;
  try {
    const current = await loadDesk();
    if (request !== revision) return;
    desk.value = current;
    if (issued.value && !current.clients.some((client) => client.id === issued.value?.id))
      dismiss();
  } catch (cause) {
    if (request !== revision) return;
    if (cause instanceof Error && "status" in cause && cause.status === 401) {
      if (desk.value) error.value = "Your session expired. Sign in again.";
      clearDesk();
    } else error.value = "Couldn't refresh the desk. Check your connection and reload.";
  }
}

async function act(action: () => Promise<unknown>, message: string) {
  if (busy.value) return;
  busy.value = true;
  revision++;
  error.value = "";
  feedback.value = "";
  try {
    await action();
    feedback.value = message;
  } catch (cause) {
    const status = cause instanceof Error && "status" in cause ? cause.status : undefined;
    if (status === 401) error.value = "Check your operator key and sign in again.";
    else if (status === 409)
      error.value = "That name or notice is no longer available. Review the latest list.";
    else if (status === 503)
      error.value = "Operator access isn't configured. Check the server environment.";
    else error.value = "Couldn't confirm the change. Check the desk before trying again.";
  } finally {
    operatorKey.value = "";
    await refresh();
    busy.value = false;
  }
}

function login() {
  return act(
    () => $fetch("/api/login", { method: "POST", body: { password: operatorKey.value } }),
    "Signed in for 30 minutes.",
  );
}

function logout() {
  return act(async () => {
    await $fetch("/api/logout", { method: "POST" });
    clearDesk();
  }, "Signed out.");
}

function authorize() {
  return act(async () => {
    const client = await $fetch("/api/clients", { method: "POST", body: { name: name.value } });
    issued.value = client;
    name.value = "";
    await nextTick();
    keyField.value?.select();
  }, "Client authorized. Save the key now.");
}

function dismiss() {
  issued.value = undefined;
  feedback.value = "";
}

function revoke(id: string, label: string) {
  if (
    !confirm(
      `Revoke access for ${label}? Pending notices will be cancelled. Published notices will stay up.`,
    )
  )
    return;
  return act(() => $fetch("/api/revoke", { method: "POST", body: { id } }), "Access revoked.");
}

function decide(taskId: string, action: "publish" | "decline" | "remove") {
  const messages = {
    publish: "Notice published.",
    decline: "Notice declined.",
    remove: "Notice removed from the board.",
  };
  return act(
    () => $fetch("/api/decide", { method: "POST", body: { taskId, action } }),
    messages[action],
  );
}
</script>

<template>
  <div class="row">
    <h1>Review desk</h1>
    <div v-if="desk" class="actions">
      <button class="quiet" @click="paused = !paused">
        {{ paused ? "Resume updates" : "Pause updates" }}
      </button>
      <button class="quiet" :disabled="busy" @click="logout">Sign out</button>
    </div>
  </div>
  <p v-if="error" role="alert">{{ error }}</p>
  <p role="status">{{ feedback }}</p>
  <p v-if="!ready">Checking your session…</p>
  <form v-else-if="!desk" class="panel narrow" method="post" @submit.prevent="login">
    <h2>Operator sign-in</h2>
    <p>Authorize clients and decide which notices appear in public.</p>
    <label
      >Operator key<input
        v-model="operatorKey"
        name="password"
        type="password"
        autocomplete="current-password"
        required
    /></label>
    <button :disabled="busy">{{ busy ? "Signing in…" : "Sign in" }}</button>
  </form>
  <div v-else class="desk">
    <div>
      <h2>Waiting for review · {{ inbox.length }}</h2>
      <p v-if="!inbox.length" class="panel">
        Nothing waiting. New proposals from authorized clients appear here.
      </p>
      <NoticeCard
        v-for="notice in inbox"
        :key="notice.taskId"
        :title="notice.title"
        :message="notice.message"
        :expires-at="notice.expiresAt"
      >
        <template #byline><strong>From {{ notice.client }}</strong></template>
        <div class="actions">
          <button :disabled="busy" @click="decide(notice.taskId, 'publish')">
            Publish to board
          </button>
          <button class="quiet" :disabled="busy" @click="decide(notice.taskId, 'decline')">
            Decline
          </button>
        </div>
      </NoticeCard>
      <h2>Activity · past 24 hours</h2>
      <p v-if="!history.length">Reviewed and cancelled notices will appear here.</p>
      <div v-for="notice in history" :key="notice.taskId" class="item row">
        <div>
          <strong dir="auto">{{ notice.title }}</strong>
          <p v-if="notice.status === 'published'" class="message" dir="auto">
            {{ notice.message }}
          </p>
          <div>{{ notice.client }} · {{ notice.status }}</div>
        </div>
        <button
          v-if="notice.status === 'published'"
          class="quiet"
          :disabled="busy"
          @click="decide(notice.taskId, 'remove')"
        >
          Take down
        </button>
      </div>
    </div>
    <aside class="panel">
      <h2>Client access</h2>
      <p>
        Each key can propose notices, track its own requests and cancel pending ones. It cannot
        publish.
      </p>
      <div v-if="issued">
        <label
          >Client key · shown once<input
            ref="keyField"
            :value="issued.key"
            readonly
            autocomplete="off"
            @focus="keyField?.select()"
        /></label>
        <p>
          Share privately. Use it on the Submit page or as the <code>X-Board-Key</code> header at
          <code>/mcp</code>.
        </p>
        <button @click="dismiss">I've saved the key</button>
      </div>
      <form v-else @submit.prevent="authorize">
        <label
          >Client name<input
            v-model.trim="name"
            name="client"
            maxlength="48"
            required
            placeholder="Repair café"
        /></label>
        <button :disabled="busy">Authorize client</button>
      </form>
      <div v-for="client in desk.clients" :key="client.id" class="item row">
        <strong>{{ client.name }}</strong>
        <button
          class="quiet"
          :aria-label="`Revoke ${client.name}`"
          :disabled="busy"
          @click="revoke(client.id, client.name)"
        >
          Revoke
        </button>
      </div>
    </aside>
  </div>
</template>
