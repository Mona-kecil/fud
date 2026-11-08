<script lang="ts" generics="T extends { counterparty: string; request: number }">
  import { displayName } from "../../../app/month";

  import styles from "../../../app/nota/nota.module.css";

  let {
    errors,
    onRetry,
    action = "menyimpan",
  }: {
    errors: T[];
    onRetry: (error: T) => void;
    action?: string;
  } = $props();
</script>

{#each errors as error (error.request)}
  <p class={styles.failure} role="alert">
    Gagal {action}
    {displayName(error.counterparty) || "Tanpa nama"}.
    <button class={styles.chip} onclick={() => onRetry(error)}> Coba lagi </button>
  </p>
{/each}
