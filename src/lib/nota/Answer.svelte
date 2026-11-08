<script lang="ts">
  import { dayLabel } from "../../../app/month";
  import { standing, getNota } from "./context";

  import Rolling from "./Rolling.svelte";

  import styles from "../../../app/nota/nota.module.css";

  const nota = getNota();
  let { live, historyPending } = $derived(nota);
  let data = $derived(nota.live.data!);
  let current = $derived(live.month === live.currentMonth);
  let { text, gap, level } = $derived(standing(data.everydayMinor, data.normalMinor));
  let when = $derived(current ? `sampai ${dayLabel(live.today, false)}` : "sebulan");
</script>

{#if historyPending}
  <p class={styles.answer} role="status">Memperbarui pembanding…</p>
{:else if data.normalMinor === null}
  <p class={styles.answer}>Pembanding tersedia setelah ada tiga bulan sebelumnya.</p>
{:else if gap === null}
  <p class={styles.answer}>
    Harian: {text.toLowerCase()}.
  </p>
{:else if text === "Sesuai kebiasaan"}
  <p class={styles.answer}>
    Pengeluaran harian sesuai kebiasaan {when}.
  </p>
{:else}
  <p class={styles.answer}>
    Pengeluaran harian{" "}
    <span class={styles.level} data-level={level ?? undefined}>
      <Rolling value={Math.abs(gap)} />
    </span>{" "}
    {gap > 0 ? "di atas" : "di bawah"} kebiasaan {when}.
  </p>
{/if}
