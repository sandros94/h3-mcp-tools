<script setup lang="ts">
useHead({ htmlAttrs: { lang: "en" }, titleTemplate: "%s · Common Room" });
</script>

<template>
  <a class="skip" href="#main">Skip to content</a>
  <header>
    <NuxtLink class="brand" to="/">
      <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
        <rect x="1" y="1" width="30" height="30" rx="8" fill="currentColor" />
        <path d="M8 11h16M8 16h16M8 21h10" stroke="#fffdf5" stroke-width="3" />
      </svg>
      Common Room
    </NuxtLink>
    <nav aria-label="Main">
      <NuxtLink to="/">Board</NuxtLink>
      <NuxtLink to="/submit">Submit</NuxtLink>
      <NuxtLink to="/desk">Review desk</NuxtLink>
    </nav>
  </header>
  <main id="main"><NuxtPage /></main>
</template>
