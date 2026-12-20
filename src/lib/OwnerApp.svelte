<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { page } from "$app/state";
  import type { Bootstrap } from "./bootstrap";
  import { createOwner } from "./owner.svelte";
  import { mountOwner } from "./owner-lifecycle";
  import { identifyMonitor } from "./monitor";
  import Nota from "./nota/Nota.svelte";
  let { bootstrap }: { bootstrap: Extract<Bootstrap, { kind: "owner" }> } = $props();
  const owner = untrack(() =>
    createOwner(bootstrap, () => new URL((page.shallow?.url ?? page.url).href)),
  );
  $effect(() => {
    owner.sync();
  });
  onMount(() => {
    identifyMonitor(bootstrap.monitorId);
    return mountOwner(owner);
  });
</script>

<Nota live={owner.live} />
