<script lang="ts">
  import type { Component } from "svelte";
  let {
    view,
  }: {
    view: { component: Component<Record<string, unknown>>; props: Record<string, unknown> } | null;
  } = $props();
</script>

{#if view}{#key view.component}<view.component {...view.props} />{/key}{/if}
