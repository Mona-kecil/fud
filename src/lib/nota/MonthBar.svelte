<script lang="ts">
  import { monthLabel, shiftMonth } from "../../../app/month";
  import { getNota } from "./context";
  import Icon from "./Icon.svelte";

  import styles from "../../../app/nota/nota.module.css";

  const nota = getNota();
  let { live, showMonth } = $derived(nota);
  let { month, currentMonth, data } = $derived(live);
  let earliest = $derived(data?.earliestMonth ?? null);
</script>

<nav class={styles.monthBar} aria-label="Bulan pengeluaran">
  <button
    class={styles.iconButton}
    aria-label="Bulan sebelumnya"
    disabled={earliest === null || month <= earliest}
    onclick={() => showMonth(shiftMonth(month, -1))}
  >
    <Icon name="ChevronLeft" />
  </button>
  <h1 class={styles.monthTitle} aria-live="polite">
    {monthLabel(month)}
  </h1>
  <button
    class={styles.iconButton}
    aria-label="Bulan berikutnya"
    disabled={month >= currentMonth}
    onclick={() => showMonth(shiftMonth(month, 1))}
  >
    <Icon name="ChevronRight" />
  </button>
</nav>
