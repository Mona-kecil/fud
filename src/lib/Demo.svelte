<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";

  import { createDemo } from "./demo-controller.svelte";
  import Nota from "./nota/Nota.svelte";

  const demo = createDemo(() => new URL((page.shallow?.url ?? page.url).href));
  onMount(() => demo.mount());
</script>

<Nota live={demo.live} />
