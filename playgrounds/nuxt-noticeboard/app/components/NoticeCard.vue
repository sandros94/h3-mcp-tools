<script setup lang="ts">
defineProps<{ title: string; message: string; expiresAt: number }>();
</script>

<template>
  <article class="card">
    <slot name="byline" />
    <h3 dir="auto">{{ title }}</h3>
    <p dir="auto" class="message">{{ message }}</p>
    <p class="small">
      Expires
      <time :datetime="new Date(expiresAt).toISOString()">{{
        new Date(expiresAt).toUTCString()
      }}</time>
    </p>
    <slot />
  </article>
</template>
