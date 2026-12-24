export function useRefresh(refresh: () => Promise<unknown>) {
  const paused = ref(false);
  let timer: ReturnType<typeof setInterval>;
  let refreshing = false;
  onMounted(() => {
    timer = setInterval(async () => {
      if (refreshing || paused.value || document.hidden) return;
      refreshing = true;
      try {
        await refresh();
      } finally {
        refreshing = false;
      }
    }, 5000);
  });
  onUnmounted(() => clearInterval(timer));
  return paused;
}
