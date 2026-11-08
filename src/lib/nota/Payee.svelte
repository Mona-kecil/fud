<script lang="ts">
  import { css } from "./style";

  import { netAmount, formatUnsignedAmount } from "../../../app/money";
  import {
    dayLabel,
    displayName,
    jakartaDate,
    monthLabel,
    payeesFor,
    transactionName,
  } from "../../../app/month";
  import { clock, cx, groupLabel, ink, getNota, type PayeeData } from "./context";
  import Dot from "./Dot.svelte";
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
  let { payee }: { payee: PayeeData } = $props();
  const nota = getNota();
  let { live, chooseGroups, saveGroup, showMonth, monthHref, pendingGroups } = $derived(nota);
  let saving = $derived(pendingGroups.has(payee.name));
  let visible = $state(3);
  let revealed = $state<string | null>(null);
  function revealHeading(element: HTMLHeadingElement, selected: boolean) {
    const update = (selected: boolean) => {
      if (selected) element.focus();
    };
    update(selected);
    return { update };
  }
  let own = $derived(payee.group === "own");
  let chartLabel = $derived(own ? "Perpindahan tiap bulan" : "Pengeluaran tiap bulan");
  let foreign = $derived(payee.transactions.some(({ currency }) => currency !== "IDR"));
  let peak = $derived(Math.max(1, ...payee.months.map(({ amountMinor }) => Math.abs(amountMinor))));
  let suggestion = $derived(
    payee.group === null &&
      payee.suggestedGroup &&
      (!live.preferences || live.preferences.groups.includes(payee.suggestedGroup))
      ? payee.suggestedGroup
      : null,
  );
  let sheetPayee = $derived(
    payeesFor(payee.transactions)[0] ?? {
      name: payee.name,
      counterparty: payee.counterparty,
      amountMinor: payee.spentMinor,
      otherAmounts: [],
      group: payee.group,
    },
  );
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

<h1 class={styles.screenTitle}>{displayName(payee.counterparty) || "Tanpa nama"}</h1>
<p class={styles.lead}>
  <span class={styles.rowSub}>
    {own ? "Dipindahkan · tidak dihitung" : "Pengeluaran"}
  </span>
  <br />
  <strong class={cx(styles.num, styles.payeeTotal)}>{netAmount(payee.spentMinor)}</strong>

  {#if foreign}
    <span class={styles.rowSub}> Hanya IDR</span>
  {/if}
</p>

<Slip>
  <div class={styles.line} style={css({ alignItems: "center" })}>
    <span class={styles.rowText}>
      <span class={styles.rowSub}>Kategori</span>
      <span class={styles.name} style={css({ fontWeight: 650 })}>
        <Dot group={payee.group} />
        {groupLabel(payee.group)}
      </span>
    </span>
  </div>
  <div class={styles.decisionActions}>
    {#if suggestion !== null}
      <button class={styles.button} onclick={() => saveGroup(payee, suggestion)}>
        Pilih {groupLabel(suggestion)}
      </button>
    {/if}

    <button
      class={styles.button}
      data-quiet=""
      disabled={saving}
      onclick={() =>
        chooseGroups([sheetPayee], {
          remove: true,
          period: "sepanjang waktu",
          suggestions: suggestion ? [{ name: payee.name, group: suggestion }] : [],
        })}
    >
      {saving ? "Menyimpan…" : "Ubah"}
    </button>
  </div>
</Slip>

{#if payee.months.length > 0}
  <Slip>
    <SlipHead title={chartLabel} meta={`sampai ${dayLabel(payee.today, false)}`} />
    <ul class={styles.bars} style={css(ink(payee.group))} aria-label={chartLabel}>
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
              {monthLabel(month, false).slice(0, 1)}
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
      <dt>Pembayaran</dt>
      <dd class={styles.num}>{payee.count}</dd>
    </div>
    <div>
      <dt>Rata-rata pembayaran</dt>
      <dd class={styles.num}>
        {payee.averageDebitMinor === null ? "—" : formatUnsignedAmount(payee.averageDebitMinor)}
      </dd>
    </div>
    <div>
      <dt>Pembayaran pertama</dt>
      <dd class={styles.num}>
        {#if payee.firstDate}
          <time datetime={payee.firstDate}>{fullDate(payee.firstDate)}</time>
        {:else}
          {"—"}
        {/if}
      </dd>
    </div>
    <div>
      <dt>Pembayaran terakhir</dt>
      <dd class={styles.num}>
        {#if payee.latestDate}
          <time datetime={payee.latestDate}>{fullDate(payee.latestDate)}</time>
        {:else}
          {"—"}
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
        <span class={styles.num}>{transactions.length} pembayaran</span>
      </h2>

      {#each transactions as transaction (transaction._id)}
        <div class={cx(styles.line, styles.payment)}>
          <span class={styles.rowText}>
            <span class={styles.line}>
              <span class={styles.name}>{transactionName(transaction)}</span>
              <span class={styles.leader}></span>
              <span class={cx(styles.num, styles.amount, transaction.big && styles.red)}>
                {transaction.direction === "credit" ? "+" : ""}
                {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
              </span>
            </span>
            <time
              class={cx(styles.rowSub, styles.num)}
              datetime={new Date(transaction.occurredAt).toISOString()}
            >
              {dayLabel(jakartaDate(transaction.occurredAt), false)} ·{" "}
              {clock(transaction.occurredAt)}
              {transaction.big ? " · Pembayaran besar" : ""}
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
      Tampilkan pembayaran sebelumnya
    </button>
  {/if}
</section>
