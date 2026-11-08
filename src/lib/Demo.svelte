<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import type { Bootstrap } from "./bootstrap";
  import { createDemo } from "./demo-controller.svelte";
  import Nota from "./nota/Nota.svelte";
  let { bootstrap }: { bootstrap?: Extract<Bootstrap, { kind: "demo" }> } = $props();
  const demo = createDemo(() => new URL((page.shallow?.url ?? page.url).href));
  onMount(() => demo.mount());
</script>

<Nota live={demo.live} initialView={bootstrap?.initialView} />
