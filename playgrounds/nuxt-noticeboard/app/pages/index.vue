<script setup lang="ts">
useSeoMeta({
  title: "Noticeboard",
  description: "Today's announcements and events at the Common Room.",
});
const { data, error, refresh } = await useFetch("/api/notices");
const paused = useRefresh(refresh);
</script>

<template>
  <div class="row">
    <h1>Noticeboard</h1>
    <button class="quiet" @click="paused = !paused">
      {{ paused ? "Resume updates" : "Pause updates" }}
    </button>
  </div>
  <p v-if="error" role="alert">
    Couldn't load the board. <button @click="refresh()">Try again</button>
  </p>
  <section v-else-if="data?.length">
    <h2>On display · {{ data.length }}</h2>
    <div class="grid">
      <NoticeCard v-for="(notice, index) in data" :key="index" v-bind="notice" />
    </div>
  </section>
  <section v-else class="empty">
    <div class="paper" aria-hidden="true"><span></span></div>
    <h2>No notices on display</h2>
    <p>Have an event or an update to share? Send a notice for review.</p>
    <NuxtLink class="button" to="/submit">Submit a notice</NuxtLink>
  </section>
</template>
