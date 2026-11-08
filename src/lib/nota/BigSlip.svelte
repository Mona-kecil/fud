<script lang="ts">
  import { formatUnsignedAmount } from "../../../app/money";
  import { dayLabel, jakartaDate, payeeKey, transactionName } from "../../../app/month";
  import { cx, groupLabel, getNota } from "./context";

  import Rolling from "./Rolling.svelte";
  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";
  import styles from "../../../app/nota/nota.module.css";

  const nota = getNota();
  let { openPayee } = $derived(nota);
  let data = $derived(nota.live.data!);
  let big = $derived(data.transactions.filter(({ big }) => big));
</script>

<Slip>
  <SlipHead title="Pembayaran besar">
    {#snippet meta()}
      {#if big.length === 0}
        {undefined}
      {:else}
        <Rolling value={data.bigMinor} signed className={cx(data.bigMinor > 0 && styles.red)} />
      {/if}
    {/snippet}
  </SlipHead>

  {#if big.length === 0}
    <p class={styles.empty}>Tidak ada pembayaran besar bulan ini.</p>
  {/if}

  {#each big as transaction (transaction._id)}
    {@const credit = transaction.direction === "credit"}
    <button class={styles.row} onclick={() => openPayee(payeeKey(transaction.counterparty))}>
      <span class={styles.rowText}>
        <span class={styles.line}>
          <span class={styles.name}>{transactionName(transaction)}</span>
          <span class={styles.leader}></span>
          <span class={cx(styles.num, styles.amount, !credit && styles.red)}>
            {credit ? "+" : ""}
            {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
          </span>
        </span>
        <span class={styles.rowSub}>
          {dayLabel(jakartaDate(transaction.occurredAt))} · {groupLabel(transaction.group)}
          {credit ? " · pengembalian dana" : ""}
        </span>
      </span>
    </button>
  {/each}
</Slip>
