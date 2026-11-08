<script lang="ts">
  import { css } from "./style";

  import { netAmount } from "../../../app/money";
  import { dayLabel, daysFor } from "../../../app/month";
  import { cx, groupLabel, getNota } from "./context";

  import Slip from "./Slip.svelte";

  import styles from "../../../app/nota/nota.module.css";
  import TransactionRow from "./TransactionRow.svelte";

  const nota = getNota();
  let { filter, showGroup } = $derived(nota);
  let data = $derived(nota.live.data!);
  let days = $derived(daysFor(data.transactions, filter));
</script>

<section id="nota-days" aria-label="Transaksi" style={css({ scrollMarginTop: 64 })}>
  {#if filter !== undefined}
    <div class={styles.filterBar}>
      <span>
        Kategori <strong>{groupLabel(filter)}</strong>
      </span>
      <button class={styles.chip} onclick={() => showGroup(undefined)}> Tampilkan semua </button>
    </div>
  {/if}

  {#if days.length === 0}
    <Slip>
      {#if filter === undefined}
        <img class={styles.emptyMascot} src="/mascot.png" alt="" width={110} height={110} />
      {/if}

      <p class={styles.empty}>
        {filter === undefined
          ? "Belum ada transaksi bulan ini."
          : "Belum ada transaksi di kategori ini."}
      </p>
    </Slip>
  {/if}

  {#each days as day (day.date)}
    <Slip>
      <h2 class={styles.dayHead}>
        <span>{dayLabel(day.date)}</span>
        <span class={styles.num}>{day.transactions.length}×</span>
      </h2>

      {#each day.transactions as transaction (transaction._id)}
        <TransactionRow {transaction} />
      {/each}

      <div class={styles.subtotal}>
        <span>Subtotal</span>
        <span class={styles.leader}></span>
        <span class={cx(styles.num, styles.amount)}>{netAmount(day.amountMinor)}</span>
      </div>
    </Slip>
  {/each}
</section>
