<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { page } from "$app/state";
  import type { Bootstrap } from "./bootstrap";
  import { createOwner } from "./owner.svelte";
  import { generationKey } from "../../app/snapshot";
  import Nota from "./nota/Nota.svelte";
  let { bootstrap }: { bootstrap: Extract<Bootstrap, { kind: "owner" }> } = $props();
  const owner = untrack(() =>
    createOwner(bootstrap, () => new URL((page.shallow?.url ?? page.url).href)),
  );
  $effect(() => {
    owner.sync();
  });
  onMount(() => {
    owner.mount();
    const changed = (event: StorageEvent) => {
      if (event.key === generationKey) window.location.reload();
    };
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener("storage", changed);
      owner.dispose();
    };
  });
</script>

<Nota live={owner.live} initialView={bootstrap.initialView} />
