<script lang="ts">
  import { getNota } from "./context";

  import styles from "../../../app/nota/nota.module.css";

  import MonthsSlip from "./MonthsSlip.svelte";

  function median(values: number[]) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2
      ? sorted[middle]
      : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
  }
  const nota = getNota();
  let { live } = $derived(nota);
  let { trends } = $derived(live);
  let usual = $derived(
    median(
      trends?.months.filter(({ partial }) => !partial).map(({ spentMinor }) => spentMinor) ?? [],
    ),
  );
</script>

{#if trends === undefined}
  <p class={styles.lead} role="status">Memuat tren…</p>
{:else if trends === null || trends.months.length === 0}
  <p class={styles.lead}>
    {trends === null ? "Catatan belum dapat dimuat. Coba muat ulang." : "Belum ada transaksi."}
  </p>
{:else}
  <MonthsSlip {trends} {usual} />
{/if}
