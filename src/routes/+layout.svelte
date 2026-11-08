<script lang="ts">
  import "@fontsource-variable/plus-jakarta-sans";
  import "../../app/globals.css";
  import { onMount, type Snippet } from "svelte";

  let { children }: { children: Snippet } = $props();

  onMount(() => {
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  });
</script>

{@render children()}

<style>
  :global(html) {
    --nota-sans: "Plus Jakarta Sans Variable";
  }
</style>
