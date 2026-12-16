<script lang="ts">
  import { resolve } from "$app/paths";
  import { formatUnsignedAmount } from "../../../app/money";
  import {
    dayLabel,
    jakartaDate,
    payeeKey,
    transactionName,
    type MonthTransaction,
  } from "../../../app/month";
  import { categoryLabel, clock, cx, getNota } from "./context";
  import { inPlace } from "./navigation";

  import GroupIcon from "./GroupIcon.svelte";

  import styles from "../../../app/nota/nota.module.css";

  let {
    transaction,
    recent = false,
    anchor = true,
  }: { transaction: MonthTransaction; recent?: boolean; anchor?: boolean } = $props();
  const nota = getNota();
  let { live, openPayee, payeeHref } = $derived(nota);
  let unseen = $derived(live.unseen.has(transaction._id));
  let ref = $state<HTMLAnchorElement | null>(null);
  let { markSeen } = $derived(live);
  $effect(() => {
    const element = ref;
    const id = transaction._id;
    const mark = markSeen;
    if (!unseen || !element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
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
  const date = $derived(jakartaDate(transaction.occurredAt));
  let foreign = $derived(transaction.currency !== "IDR");
  let credit = $derived(transaction.direction === "credit");
  // Own and uncategorized tints fall below text contrast on the paper.
  const tint = $derived(
    transaction.group === null || transaction.group === "own"
      ? undefined
      : `var(--g-${transaction.group})`,
  );
</script>

<a
  bind:this={ref}
  data-transaction=""
  href={resolve(payeeHref(payeeKey(transaction.counterparty)))}
  id={anchor ? `nota-${transaction._id}` : undefined}
  class={cx(styles.row, unseen && styles.printed)}
  class:credit
  onclick={inPlace(() => {
    markSeen(transaction._id);
    openPayee(payeeKey(transaction.counterparty), transaction);
  })}
>
  <GroupIcon group={transaction.group} />
  <span class={styles.rowText}>
    <span class="main">
      <span class="merchant">
        {#if unseen}
          <span class={styles.mark} role="img" aria-label="Baru"></span>
        {/if}

        {transactionName(transaction)}
      </span>

      <span class={cx(styles.num)}>
        {credit ? "+" : ""}
        {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
      </span>
    </span>
    <span class={styles.rowSub}>
      <span class="category" style:color={tint}>{categoryLabel(transaction.group)}</span> ·
      <time datetime={new Date(transaction.occurredAt).toISOString()}>
        {#if recent}
          {`${date === live.today ? "Hari ini" : dayLabel(date, false)} · `}
        {:else}
          <span class={styles.srOnly}>{`${dayLabel(date, false)} ${date.slice(0, 4)} · `}</span>
        {/if}{clock(transaction.occurredAt)}
      </time>
      {transaction.group === "own" ? " · tidak dihitung" : ""}
      {transaction.incoming ? " · uang masuk" : credit ? " · pengembalian dana" : ""}
      {foreign ? ` · ${transaction.currency}, tidak dihitung` : ""}
    </span>
  </span>
</a>

<style>
  .main {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .merchant {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .main > span:last-child {
    flex-shrink: 0;
  }
  .category {
    font-weight: 600;
  }
  .credit .main > span:last-child {
    color: var(--g-groceries);
  }
  .main + span {
    white-space: normal;
    overflow-wrap: anywhere;
    line-height: 1.55;
  }
  @media (min-width: 900px) {
    .main {
      font-size: clamp(16px, 1.4vw, 18px);
      font-weight: 660;
      letter-spacing: -0.022em;
    }
    .main + span {
      font-size: 15px;
      margin-top: 3px;
    }
  }
  @media (max-width: 380px) {
    .main {
      gap: 8px;
      font-size: 14px;
    }
    .main .merchant {
      white-space: normal;
      overflow-wrap: anywhere;
    }
  }
</style>
