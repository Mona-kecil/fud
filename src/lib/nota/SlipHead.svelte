<script lang="ts">
  import type { Snippet } from "svelte";

  import { cx } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  let { title, meta }: { title: string; meta?: string | number | Snippet } = $props();
</script>

<header class={styles.slipHead}>
  <h2 class={styles.slipTitle}>{title}</h2>

  {#if meta !== undefined}
    <div class={cx(styles.slipMeta, styles.num)}>
      {#if typeof meta === "function"}
        {@render meta()}
      {:else}
        {meta}
      {/if}
    </div>
  {/if}
</header>
