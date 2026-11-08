<script lang="ts">
  import Root from "$lib/Root.svelte";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();
</script>

<Root bootstrap={data.bootstrap} />
