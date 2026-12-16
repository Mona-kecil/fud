<script lang="ts">
  import { css } from "./style";

  import { netAmount, formatUnsignedAmount } from "../../../app/money";
  import { netMinor } from "../../../domain/spendingRules";
  import {
    dayLabel,
    displayName,
    jakartaDate,
    monthLabel,
    transactionName,
  } from "../../../app/month";
  import { clock, cx, ink, getNota, type PayeeData } from "./context";
  import Correction from "./Correction.svelte";
  import DeleteTransaction from "./DeleteTransaction.svelte";
  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";
  import styles from "../../../app/nota/nota.module.css";

  function fullDate(date: string) {
    return new Intl.DateTimeFormat("id-ID", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "Asia/Jakarta",
    }).format(new Date(`${date}T00:00:00+07:00`));
  }
  const since = (date: string) =>
    new Intl.DateTimeFormat("id-ID", {
      month: "short",
      year: "numeric",
      timeZone: "Asia/Jakarta",
    }).format(new Date(`${date}T00:00:00+07:00`));
  let { payee }: { payee: PayeeData } = $props();
  const nota = getNota();
  let { live, showMonth, monthHref } = $derived(nota);

  const selected = $derived(
    payee.transactions.find((row) => row._id === nota.selectedTransaction?._id),
  );
  // The tapped Transaction is gone and nothing else is left: leave the empty page.
  $effect(() => {
    if (nota.selectedTransaction && payee.transactions.length === 0) nota.closePayee();
  });
  // The row leaves the page when the Owner confirms. Focus stays on the page, not <body>.
  let heading = $state<HTMLHeadingElement>();
  let wasSelected = false;
  $effect(() => {
    const isSelected = selected !== undefined;
    if (wasSelected && !isSelected && payee.transactions.length > 0)
      heading?.focus({ preventScroll: true });
    wasSelected = isSelected;
  });
  let visible = $state(3);
  let revealed = $state<string | null>(null);
  function revealHeading(element: HTMLHeadingElement, selected: boolean) {
    const update = (selected: boolean) => {
      if (selected) element.focus();
    };
    update(selected);
    return { update };
  }
  const displayed = $derived(payee.group ?? payee.automaticGroup ?? null);
  const hasIncoming = $derived(payee.transactions.some((row) => row.incoming));
  const onlyIncoming = $derived(hasIncoming && payee.transactions.every((row) => row.incoming));
  const incomingIdr = $derived(
    payee.transactions.reduce(
      (sum, row) => (row.incoming && row.currency === "IDR" ? sum + row.amountMinor : sum),
      0,
    ),
  );
  let own = $derived(payee.group === "own");
  const verb = $derived(onlyIncoming ? "Masuk" : own ? "Dipindahkan" : "Habis");
  const monthAmount = $derived(
    payee.transactions.reduce((sum, row) => {
      if (jakartaDate(row.occurredAt).slice(0, 7) !== live.month) return sum;
      if (!onlyIncoming) return sum + netMinor(row);
      return row.incoming && row.currency === "IDR" ? sum + row.amountMinor : sum;
    }, 0),
  );
  let chartLabel = $derived(own ? "Perpindahan tiap bulan" : "Pengeluaran tiap bulan");
  let foreign = $derived(payee.transactions.some(({ currency }) => currency !== "IDR"));
  let peak = $derived(Math.max(1, ...payee.months.map(({ amountMinor }) => Math.abs(amountMinor))));
  let monthRows = $derived.by(() => {
    const months = new Map<string, PayeeData["transactions"]>();
    for (const transaction of payee.transactions) {
      const month = jakartaDate(transaction.occurredAt).slice(0, 7);
      months.set(month, [...(months.get(month) ?? []), transaction]);
    }
    return [...months];
  });
  const monthLink = (month: string) => ({
    href: monthHref(month),
    onclick: (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
        return;
      event.preventDefault();
      showMonth(month);
    },
  });
</script>

<h1 bind:this={heading} class={styles.screenTitle} tabindex="-1">
  {displayName(payee.counterparty) || "Tanpa nama"}
</h1>
{#if selected}
  <section class="picked" aria-label="Transaksi yang dipilih">
    <div>
      {transactionName(selected)}<small
        >{fullDate(jakartaDate(selected.occurredAt))} · {clock(selected.occurredAt)} WIB</small
      >
    </div>
    <b
      >{selected.direction === "credit" ? "+" : ""}{formatUnsignedAmount(
        selected.amountMinor,
        selected.currency,
      )}</b
    >
  </section>
  <DeleteTransaction transaction={selected} />
{/if}
{#if !onlyIncoming}<Correction {payee} />{/if}

<dl class="stats">
  <div>
    <dt>{verb} di {monthLabel(live.month, false)}</dt>
    <dd class={styles.num}>{netAmount(monthAmount)}</dd>
  </div>
  {#if payee.firstDate}
    <div>
      <dt>{verb} sejak {since(payee.firstDate)}</dt>
      <dd class={styles.num}>{netAmount(onlyIncoming ? incomingIdr : payee.spentMinor)}</dd>
    </div>
  {/if}
</dl>
{#if foreign}<p class="foreign">Hanya IDR</p>{/if}

{#if !onlyIncoming && payee.months.length > 0}
  <Slip>
    <SlipHead title={chartLabel} meta={`sampai ${dayLabel(payee.today, false)}`} />
    <ul class={styles.bars} style={css(ink(displayed))} aria-label={chartLabel}>
      {#each payee.months as { month, amountMinor } (month)}
        <li class={styles.bar}>
          <a
            class={styles.barLink}
            aria-label={`${monthLabel(month)}: ${netAmount(amountMinor)}`}
            {...monthLink(month)}
          >
            <span
              class={styles.barFill}
              data-partial={month === live.currentMonth ? "" : undefined}
              data-negative={amountMinor < 0 ? "" : undefined}
              style={css({ height: `${(Math.abs(amountMinor) / peak) * 100}%` })}
            ></span>
            <span class={cx(styles.barLabel, styles.num)}>
              {monthLabel(month, false).slice(0, payee.months.length > 9 ? 1 : 3)}
            </span>
          </a>
        </li>
      {/each}
    </ul>
  </Slip>
{/if}

<Slip>
  <dl class={styles.facts}>
    <div>
      <dt>{hasIncoming ? "Transaksi" : "Pembayaran"}</dt>
      <dd class={styles.num}>{payee.count}</dd>
    </div>
    {#if !onlyIncoming}
      <div>
        <dt>Rata-rata pembayaran</dt>
        <dd class={styles.num}>
          {payee.averageDebitMinor === null ? "—" : formatUnsignedAmount(payee.averageDebitMinor)}
        </dd>
      </div>
    {/if}
    <div>
      <dt>{hasIncoming ? "Transaksi" : "Pembayaran"} pertama</dt>
      <dd class={styles.num}>
        {#if payee.firstDate}
          <time datetime={payee.firstDate}>{fullDate(payee.firstDate)}</time>
        {:else}
          —
        {/if}
      </dd>
    </div>
    <div>
      <dt>{hasIncoming ? "Transaksi" : "Pembayaran"} terakhir</dt>
      <dd class={styles.num}>
        {#if payee.latestDate}
          <time datetime={payee.latestDate}>{fullDate(payee.latestDate)}</time>
        {:else}
          —
        {/if}
      </dd>
    </div>
  </dl>
</Slip>

<section aria-label="Transaksi penerima">
  {#if monthRows.length === 0}
    <Slip>
      <p class={styles.empty}>Belum ada transaksi untuk penerima ini.</p>
    </Slip>
  {/if}

  {#each monthRows.slice(0, visible) as [month, transactions] (month)}
    <Slip>
      <h2 class={styles.dayHead} tabindex="-1" use:revealHeading={month === revealed}>
        <a class={styles.headLink} {...monthLink(month)}>
          {monthLabel(month)}
        </a>
        <span class={styles.num}
          >{transactions.length} {hasIncoming ? "transaksi" : "pembayaran"}</span
        >
      </h2>

      {#each transactions as transaction (transaction._id)}
        <div class={cx(styles.line, styles.payment)}>
          <span class={styles.rowText}>
            <span class={styles.line}>
              <span class={styles.name}>{transactionName(transaction)}</span>
              <span class={styles.leader}></span>
              <span class={cx(styles.num, styles.amount)}>
                {transaction.direction === "credit" ? "+" : ""}
                {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
              </span>
            </span>
            <time
              class={cx(styles.rowSub, styles.num)}
              datetime={new Date(transaction.occurredAt).toISOString()}
            >
              {dayLabel(jakartaDate(transaction.occurredAt), false)} ·
              {clock(transaction.occurredAt)}{transaction.incoming ? " · uang masuk" : ""}
            </time>
          </span>
        </div>
      {/each}
    </Slip>
  {/each}

  {#if visible < monthRows.length}
    <button
      class={cx(styles.chip, styles.reviewAll)}
      onclick={() => {
        revealed = monthRows[visible][0];
        visible += 6;
      }}
    >
      Tampilkan {hasIncoming ? "transaksi" : "pembayaran"} sebelumnya
    </button>
  {/if}
</section>

<style>
  .picked {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    background: var(--daily);
    font-weight: 620;
    font-size: 15px;
    overflow-wrap: anywhere;
    padding: 16px;
    border-radius: 16px;
    margin: 12px 0;
  }
  .picked b {
    flex: none;
  }
  .picked small {
    display: block;
    font-weight: 480;
    color: var(--daily-label);
    margin-top: 4px;
  }
  h1 {
    overflow-wrap: anywhere;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 8px;
    margin: 0 0 18px;
  }
  .stats div {
    min-width: 0;
    padding: 10px 14px 12px;
    border-radius: 16px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--rule);
  }
  dt {
    font-size: 12px;
    color: var(--ink-2);
  }
  dd {
    margin: 2px 0 0;
    font-size: clamp(20px, 6vw, 24px);
    font-weight: 650;
    letter-spacing: -0.03em;
    overflow-wrap: anywhere;
  }
  .foreign {
    margin: -10px 4px 18px;
    font-size: 12px;
    color: var(--ink-2);
  }
</style>
