<script lang="ts">
  import { untrack } from "svelte";
  import {
    inboxParams,
    inboxPageSize,
    transactionDateOrder,
    type InboxSelection,
    type InboxChange,
  } from "./inbox";

  import { daysFor, transactionName } from "../../../app/month";
  import { netAmount } from "../../../app/money";
  import { groupLabel, getNota } from "./context";
  import TransactionRow from "./TransactionRow.svelte";
  import styles from "../../../app/nota/nota.module.css";
  import MonthSelect from "./MonthSelect.svelte";

  const transactionDate = new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  });
  let {
    selection,
    onChange,
    listRef = $bindable(null),
    positions,
  }: {
    selection: InboxSelection;
    onChange: (change: InboxChange) => void;
    listRef: HTMLDivElement | null;
    positions: Map<string, number>;
  } = $props();
  const nota = getNota();
  let { live } = $derived(nota);
  let data = $derived(nota.data);
  let query = $derived(selection.query.trim().toLocaleLowerCase("id-ID"));
  let matches = $derived(
    [...(data?.transactions ?? [])]
      .sort(transactionDateOrder)
      .filter(
        (transaction) =>
          (selection.group === undefined || transaction.group === selection.group) &&
          `${transactionName(transaction)} ${transaction.counterparty} ${groupLabel(transaction.group)}`
            .toLocaleLowerCase("id-ID")
            .includes(query),
      ),
  );
  let filtered = $derived(selection.group !== undefined || !!query);
  const totals = $derived(new Map(daysFor(matches).map((day) => [day.date, day.amountMinor])));
  let matchedTotal = $derived([...totals.values()].reduce((sum, amount) => sum + amount, 0));
  let pages = $derived(Math.max(1, Math.ceil(matches.length / inboxPageSize)));
  let page = $derived(Math.min(selection.page, pages));
  let rows = $derived(matches.slice((page - 1) * inboxPageSize, page * inboxPageSize));
  let days = $derived(daysFor(rows));

  $effect(() => {
    if (data && page !== selection.page) onChange({ kind: "clamp-page", page });
  });
  let positionKey = $derived(inboxParams(live.month, selection).toString());
  $effect(() => {
    const key = positionKey;
    if (data && page === selection.page && listRef)
      listRef.scrollTop = untrack(() => positions.get(key)) ?? 0;
  });
</script>

<div class={styles.inboxMonth}>
  <MonthSelect />
  <strong class={styles.num} data-month-total>
    {data ? netAmount(data.spentMinor) : "…"}
  </strong>
</div>
<div class={styles.inboxControls}>
  <input
    type="search"
    aria-label="Cari transaksi"
    placeholder="Cari transaksi"
    value={selection.query}
    oninput={(event) => onChange({ kind: "query", query: event.currentTarget.value })}
  />
</div>
{#if data && filtered}
  <div class="result">
    <span
      >{matches.length} transaksi{selection.group !== undefined
        ? " · " + groupLabel(selection.group)
        : ""}</span
    ><strong>{netAmount(matchedTotal)}</strong>
    <button class={styles.chip} onclick={() => onChange({ kind: "clear" })}>Hapus filter</button>
  </div>
{/if}
<div
  class={styles.inboxList}
  bind:this={listRef}
  onscroll={(event) => {
    if (data && page === selection.page) positions.set(positionKey, event.currentTarget.scrollTop);
  }}
>
  <section id="nota-days" aria-label="Transaksi">
    {#if !data}
      <p class={styles.empty} role="status">
        {data === null ? "Catatan belum dapat dimuat. Coba muat ulang." : "Memuat bulan ini…"}
      </p>
    {:else}
      {#if rows.length === 0}
        <p class={styles.empty}>
          {data.transactions.length === 0
            ? "Belum ada transaksi bulan ini."
            : "Tidak ada transaksi yang cocok."}
        </p>
      {/if}

      {#each days as day (day.date)}
        <section class={styles.trackingDay}>
          <h2 class={styles.dayHead}>
            <span>{transactionDate.format(day.transactions[0].occurredAt)}</span>
            <span class={styles.num} data-day-total="">{netAmount(totals.get(day.date) ?? 0)}</span>
          </h2>

          {#each day.transactions as transaction (transaction._id)}
            <TransactionRow {transaction} />
          {/each}
        </section>
      {/each}
    {/if}
  </section>
</div>
{#if pages > 1}<nav class={styles.inboxPager} aria-label="Halaman transaksi">
    <button
      class={styles.chip}
      disabled={!data || page === 1}
      onclick={() => onChange({ kind: "page", page: page - 1 })}
    >
      Sebelumnya
    </button>
    <span class={styles.num} role="status" aria-label={`Halaman ${page} dari ${pages}`}>
      {page} / {pages}
    </span>
    <button
      class={styles.chip}
      disabled={!data || page === pages}
      onclick={() => onChange({ kind: "page", page: page + 1 })}
    >
      Berikutnya
    </button>
  </nav>{/if}

<style>
  .result {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    font-size: 14px;
    gap: 12px;
    color: var(--ink-2);
    margin-bottom: 6px;
  }
  .result strong {
    font-weight: 650;
    color: var(--ink);
  }
  .result button {
    margin-left: auto;
  }
</style>
