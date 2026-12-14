<script lang="ts">
  import { dayLabel } from "../../../app/month";
  import { standing, getNota } from "./context";

  import { netAmount } from "../../../app/money";

  import styles from "../../../app/nota/nota.module.css";

  const nota = getNota();
  let { live, historyPending } = $derived(nota);
  let data = $derived(nota.data!);
  let current = $derived(live.month === live.currentMonth);
  let { text, gap, level } = $derived(
    standing(data.spentMinor, data.usualSpentMinor ?? null, false, data.rules),
  );
  let when = $derived(current ? `sampai ${dayLabel(live.today, false)}` : "sebulan");
</script>

{#if historyPending}
  <p role="status">Memperbarui pembanding…</p>
{:else if data.usualSpentMinor === null}
  <p>Pembanding tersedia setelah ada tiga bulan sebelumnya.</p>
{:else if gap === null}
  <p>
    {text}.
  </p>
{:else if text === "Sesuai kebiasaan"}
  <p>
    Pengeluaran sesuai kebiasaan {when}.
  </p>
{:else}
  <p>
    Pengeluaran
    <span class={styles.level} data-level={level ?? undefined}>
      {netAmount(Math.abs(gap))}
    </span>
    {gap > 0 ? "di atas" : "di bawah"} kebiasaan {when}.
  </p>
{/if}

<style>
  p {
    font-size: 14px;
    color: var(--ink-2);
    line-height: 1.5;
    text-wrap: pretty;
  }
  span {
    font-weight: 700;
    color: var(--ink);
  }
</style>
