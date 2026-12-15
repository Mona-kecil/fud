<script lang="ts">
  import type { Bootstrap } from "./bootstrap";
  import OwnerApp from "./OwnerApp.svelte";
  import SignedOut from "./SignedOut.svelte";
  let { bootstrap }: { bootstrap: Bootstrap } = $props();
</script>

{#if bootstrap.kind === "owner"}
  {#key bootstrap.owner}<OwnerApp {bootstrap} />{/key}
{:else}
  <SignedOut />
{/if}
