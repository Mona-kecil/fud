<script lang="ts">
  import type { Bootstrap } from "./bootstrap";
  import OwnerApp from "./OwnerApp.svelte";
  import Demo from "./Demo.svelte";
  import SignedOut from "./SignedOut.svelte";
  let { bootstrap }: { bootstrap: Bootstrap } = $props();
</script>

{#if bootstrap.kind === "owner"}
  {#key bootstrap.owner}<OwnerApp {bootstrap} />{/key}
{:else if bootstrap.kind === "demo"}
  <Demo {bootstrap} />
{:else}
  <SignedOut />
{/if}
