<script lang="ts">
  import { formatUnsignedAmount } from "../../../app/money";
  import { payeeKey, transactionName, type MonthTransaction } from "../../../app/month";
  import { clock, cx, groupLabel, getNota } from "./context";

  import Dot from "./Dot.svelte";

  import styles from "../../../app/nota/nota.module.css";

  let { transaction }: { transaction: MonthTransaction } = $props();
  const nota = getNota();
  let { live, wide, openPayee } = $derived(nota);
  let unseen = $derived(live.unseen.has(transaction._id));
  let ref = $state<HTMLButtonElement | null>(null);
  let { markSeen } = $derived(live);
  $effect(() => {
    const element = ref;
    const id = transaction._id;
    const mark = markSeen;
    if (!unseen || !element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A mark clears after the row has sat in view long enough to be read.
    const observer = new IntersectionObserver(
      ([entry]) => {
        clearTimeout(timer);
        if (entry.isIntersecting) timer = setTimeout(() => mark(id), 2400);
      },
      { threshold: 0.9 },
    );
    observer.observe(element);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  });
  let foreign = $derived(transaction.currency !== "IDR");
  let credit = $derived(transaction.direction === "credit");
</script>

<button
  bind:this={ref}
  id={`nota-${transaction._id}`}
  class={cx(styles.row, unseen && styles.printed)}
  onclick={() => {
    markSeen(transaction._id);
    openPayee(payeeKey(transaction.counterparty));
  }}
>
  {#if wide}
    <time
      class={cx(styles.time, styles.num)}
      datetime={new Date(transaction.occurredAt).toISOString()}
    >
      {clock(transaction.occurredAt)}
    </time>
  {/if}

  <span class={styles.rowText}>
    <span class={styles.line}>
      <span class={styles.name}>
        {#if unseen}
          <span class={styles.mark} role="img" aria-label="Baru"></span>
        {/if}

        {transactionName(transaction)}
      </span>
      <span class={styles.leader}></span>
      <span class={cx(styles.num, styles.amount, transaction.big && !credit && styles.red)}>
        {credit ? "+" : ""}
        {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
      </span>
    </span>
    <span class={styles.rowSub}>
      {#if !wide}
        <time datetime={new Date(transaction.occurredAt).toISOString()}>
          {new Intl.DateTimeFormat("id-ID", {
            day: "numeric",
            month: "short",
            year: "numeric",
            timeZone: "Asia/Jakarta",
          }).format(transaction.occurredAt)}{" "}
          · {clock(transaction.occurredAt)}
        </time>{" "}
        ·{" "}
      {/if}

      <Dot group={transaction.group} />
      {groupLabel(transaction.group)}
      {credit ? " · pengembalian dana" : ""}
      {foreign ? ` · ${transaction.currency}, tidak dihitung` : ""}
      {transaction.big ? " · Pembayaran besar" : ""}
    </span>
  </span>
</button>
