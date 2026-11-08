<script lang="ts">
  import { css } from "./style";
  import { netAmount } from "../../../app/money";
  import { dayLabel, daysInMonth, monthLabel, type TrendsData } from "../../../app/month";
  import { cx, getNota } from "./context";

  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";
  import AgainstRow from "./AgainstRow.svelte";
  import styles from "../../../app/nota/nota.module.css";

  let { trends }: { trends: TrendsData } = $props();
  const nota = getNota();
  let { live, showMonth } = $derived(nota);
  let partial = $derived(Number(trends.today.slice(8, 10)) < daysInMonth(trends.today.slice(0, 7)));
  let by = $derived(dayLabel(trends.today, false));
  let rows = $derived(
    [...trends.groups].sort((a, b) => {
      if (a.group === null || b.group === null) return a.group === null ? 1 : -1;
      const gap = (row: typeof a) =>
        row.usualMinor === null ? -Infinity : row.amountMinor - row.usualMinor;
      return gap(b) - gap(a);
    }),
  );
  let top = $derived(
    Math.max(1, ...rows.flatMap(({ amountMinor, usualMinor }) => [amountMinor, usualMinor ?? 0])),
  );
</script>

<Slip>
  <SlipHead title="Kategori dibanding kebiasaan" meta={partial ? `sampai ${by}` : undefined} />

  {#if rows.length === 0}
    <p class={styles.empty}>Belum ada pengeluaran IDR pada bulan-bulan ini.</p>
  {/if}

  {#each rows as row (row.group ?? "none")}
    {@const peak = Math.max(1, ...row.months)}
    {#key row.group ?? "none"}
      <AgainstRow
        {row}
        {top}
        usualLabel={partial ? `Biasanya sampai ${by}` : "Kebiasaan"}
        onClick={() => showMonth(live.currentMonth, row.group)}
      >
        <span class={styles.spark} aria-hidden="true">
          {#each row.months as amount, index (trends.months[index].month)}
            <span
              class={cx(styles.sparkBar, trends.months[index].partial && styles.barPartial)}
              style={css({ height: `${(Math.max(0, amount) / peak) * 100}%` })}
            ></span>
          {/each}
        </span>
        <span class={styles.srOnly}>
          {`Tiap bulan: ${trends.months.map(({ month, partial }, index) => `${monthLabel(month)}${partial ? " sejauh ini" : ""} ${netAmount(row.months[index])}`).join("; ")}`}
        </span>
      </AgainstRow>
    {/key}
  {/each}
</Slip>
