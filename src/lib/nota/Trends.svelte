<script lang="ts">
  import { getNota } from "./context";

  import styles from "../../../app/nota/nota.module.css";
  import Lead from "./Lead.svelte";
  import MonthsSlip from "./MonthsSlip.svelte";
  import AgainstSlip from "./AgainstSlip.svelte";

  function median(values: number[]) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2
      ? sorted[middle]
      : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
  }
  const nota = getNota();
  let { live, wide } = $derived(nota);
  let { trends } = $derived(live);
  let usual = $derived(
    median(
      trends?.months.filter(({ partial }) => !partial).map(({ spentMinor }) => spentMinor) ?? [],
    ),
  );
</script>

{#if trends === undefined}
  <h1 class={wide ? styles.screenTitle : styles.srOnly}>Tren</h1>
  <p class={styles.lead} role="status">Memuat tren…</p>
{:else if trends === null || trends.months.length === 0}
  <h1 class={wide ? styles.screenTitle : styles.srOnly}>Tren</h1>
  <p class={styles.lead}>
    {trends === null ? "Catatan belum dapat dimuat. Coba muat ulang." : "Belum ada transaksi."}
  </p>
{:else}
  <h1 class={wide ? styles.screenTitle : styles.srOnly}>Tren</h1>
  <Lead {trends} />
  <MonthsSlip {trends} {usual} />
  <AgainstSlip {trends} />
{/if}
