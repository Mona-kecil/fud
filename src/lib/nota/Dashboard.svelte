<script lang="ts">
  import { resolve } from "$app/paths";
  import { dailyMood, journalFor } from "../../../app/daily";
  import { dayLabel, monthLabel } from "../../../app/month";
  import { shiftDate } from "../../../domain/spendingSummary";
  import { formatUnsignedAmount, netAmount } from "../../../app/money";
  import { ago, getNota, verdict } from "./context";
  import { go, inPlace, screenHref } from "./navigation";
  import AskFud from "./AskFud.svelte";
  import TransferCheck from "./TransferCheck.svelte";
  import Meadow from "./Meadow.svelte";
  import TransactionRow from "./TransactionRow.svelte";
  import Icon from "./Icon.svelte";
  import styles from "../../../app/nota/nota.module.css";
  let answering = $state(false);
  const nota = getNota();
  const live = $derived(nota.live);
  const data = $derived(live.home ?? nota.data!);
  const current = $derived(live.month === live.currentMonth);
  const { today, days: timeline } = $derived(
    journalFor(data.transactions, live.today, live.home?.days),
  );
  const usual = $derived(nota.historyPending || !current ? null : (data.usualSpentMinor ?? null));
  const status = $derived(verdict(data.spentMinor, usual, data.rules));
  const scale = $derived(Math.max(data.spentMinor, usual ?? 0, 1) * 1.1);
  const mood = $derived(dailyMood(today, live.unseen, data.spentMinor, usual, data.rules));
  const amount = $derived(netAmount(current ? today.amountMinor : data.spentMinor));
  const all = $derived(
    screenHref(
      "inbox",
      live.month,
      { page: 1, query: "", group: undefined },
      live.demo ? "/demo" : "",
    ),
  );
  const connection = $derived(live.gmail?.status?.connection);
  const empty = $derived(!data.transactions.length);
  const connect = $derived(!live.demo && !connection && live.gmail?.status?.configured);
  const awaitingFirst = $derived(
    empty && current && connection && connection.lastImportedAt === null,
  );
  const summary = $derived(
    !((connect && empty) || connection?.status === "error") && !awaitingFirst,
  );
  const imported = $derived(connection?.lastImportedAt ?? null);
</script>

<div class="journal">
  <section class="opening" aria-label={current ? "Pengeluaran per hari" : "Pengeluaran sebulan"}>
    <div class="reading">
      <h1>
        {current ? "Hari ini" : monthLabel(live.month)}{#if current}<span
            >{dayLabel(live.today)}</span
          >{/if}
      </h1>
      {#if empty && (connect || awaitingFirst)}
        <h2>
          {connect
            ? "Belum ada catatan"
            : connection?.status === "error"
              ? "Koneksi terhenti"
              : "Mencari pembayaran…"}
        </h2>
      {:else}
        <strong style:--digits={Math.max(9, amount.length)}>{amount}</strong>
      {/if}
      {#if (connect && empty) || connection?.status === "error"}
        <a
          class={styles.chip}
          href={resolve(nota.href("settings"))}
          onclick={inPlace(() => go(nota.href("settings")))}
          >{connect ? "Sambungkan Gmail" : "Periksa koneksi Gmail"}</a
        >
      {:else if summary}
        {#if current && imported !== null}
          <p class="fresh">Diperbarui {ago(live.now, imported)}</p>
        {/if}
        {#if !current}
          <a
            class="month"
            href={resolve(nota.href("reports"))}
            onclick={inPlace(() => go(nota.href("reports")))}
            >Lihat ringkasan<Icon name="ChevronRight" /></a
          >
        {/if}
      {/if}
    </div>
    <Meadow {mood} />
  </section>
  {#if current && summary}
    <a
      class="card"
      href={resolve(nota.href("reports"))}
      onclick={inPlace(() => go(nota.href("reports")))}
    >
      <span class="head">
        <span>{monthLabel(live.month, false)} sampai hari ini</span>
        {#if status}
          <span class="verdict" data-level={status.level ?? undefined}>{status.text}</span>
        {/if}
      </span>
      <span class="line">
        <b data-month-total>{netAmount(data.spentMinor)}</b>
        {#if usual}<span>biasanya {formatUnsignedAmount(usual)}</span>{/if}
        <Icon name="ChevronRight" />
      </span>
      {#if usual}
        <span class="pace" aria-hidden="true">
          <i
            style:width="{(Math.max(0, data.spentMinor) / scale) * 100}%"
            data-level={status?.level ?? undefined}
          ></i>
          <u style:left="{(usual / scale) * 100}%"></u>
        </span>
      {/if}
    </a>
  {/if}
  {#if current && live.failedToday && connection && connection.status === "idle"}
    <a
      class={styles.chip}
      href={resolve(nota.href("settings"))}
      onclick={inPlace(() => go(nota.href("settings")))}
    >
      {live.failedToday} struk belum terbaca. Periksa Gmail
    </a>
  {/if}
  {#if current && !(empty && (connect || awaitingFirst))}<AskFud
      inline
      bind:active={answering}
    />{/if}
  {#if !answering}
    {#if current}<TransferCheck />{/if}
    <section class="feed" aria-label="Transaksi">
      {#each timeline as day, i (day.date)}
        <section>
          <h2 class={day.date === live.today ? styles.srOnly : undefined}>
            {current && day.date === live.today
              ? "Hari ini"
              : day.date === shiftDate(live.today, -1)
                ? "Kemarin"
                : dayLabel(day.date)}
            {#if day.date !== live.today && day.transactions.length > 1}<span
                >{netAmount(day.amountMinor)}</span
              >{/if}
          </h2>
          {#each day.transactions.slice(0, i === 0 ? 6 : 3) as transaction (transaction._id)}
            <TransactionRow {transaction} />
          {/each}
        </section>
      {:else}
        {#if !connect && !awaitingFirst}<p class={styles.empty}>
            Belum ada transaksi bulan ini.
          </p>{/if}
      {/each}
      <a class="history" href={resolve(all)} onclick={inPlace(() => go(all))}
        >Riwayat lengkap <Icon name="ChevronRight" /></a
      >
    </section>
  {/if}
</div>

<style>
  .journal {
    max-width: 896px;
    margin: auto;
  }
  .opening {
    display: grid;
    grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
    align-items: center;
    gap: 8px;
    margin: 10px 0 clamp(22px, 3vw, 38px);
  }
  .reading {
    container-type: inline-size;
    min-width: 0;
  }
  h1,
  .month,
  h2,
  .history {
    display: flex;
    align-items: center;
    gap: 10px;
    line-height: 1.3;
  }
  h1 {
    font-size: clamp(18px, 3vw, 25px);
    font-weight: 730;
    letter-spacing: -0.035em;
    flex-wrap: wrap;
    gap: 4px 12px;
  }
  h1 span {
    font-size: clamp(14px, 1.8vw, 17px);
    font-weight: 500;
    letter-spacing: -0.01em;
    color: var(--ink-2);
  }
  strong {
    display: block;
    white-space: nowrap;
    font-size: min(78px, calc(154cqw / var(--digits)));
    line-height: 1.18;
    font-weight: 785;
    letter-spacing: -0.064em;
    margin: 8px 0;
    font-variant-numeric: tabular-nums;
  }
  .month {
    font-size: clamp(14px, 2vw, 17px);
    color: var(--ink-2);
    min-height: 44px;
    width: fit-content;
    flex-wrap: wrap;
    gap: 2px 7px;
  }
  b {
    font-weight: 670;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .fresh {
    font-size: 13px;
    color: var(--ink-2);
    line-height: 1.4;
  }
  .card {
    display: block;
    min-height: 44px;
    margin: 0 0 16px;
    padding: 12px 14px 14px;
    border-radius: 18px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--rule);
    touch-action: manipulation;
    transition: transform 140ms var(--ease-out);
    font-variant-numeric: tabular-nums;
  }
  .card:active {
    transform: scale(0.99);
  }
  .head,
  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 2px 12px;
  }
  .head {
    font-size: 13px;
    color: var(--ink-2);
  }
  .verdict {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
    font-weight: 650;
    color: var(--ink);
  }
  .verdict::before {
    content: "";
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--g-groceries);
  }
  .verdict[data-level="above"]::before {
    background: var(--amber-sign);
  }
  .verdict[data-level="far"]::before {
    background: var(--red);
  }
  .line {
    flex-wrap: nowrap;
    align-items: center;
    margin-top: 2px;
    font-size: 13px;
    color: var(--ink-2);
  }
  .line b {
    margin-right: auto;
    font-size: 22px;
    letter-spacing: -0.035em;
    white-space: nowrap;
  }
  .line :global(svg) {
    flex: none;
    width: 16px;
    margin-left: -6px;
  }
  .pace {
    position: relative;
    display: block;
    height: 6px;
    margin-top: 10px;
    border-radius: 3px;
    background: var(--press);
  }
  .pace i {
    position: absolute;
    inset: 0 auto 0 0;
    border-radius: 3px;
    background: var(--yellow);
  }
  .pace i[data-level="above"] {
    background: var(--amber-sign);
  }
  .pace i[data-level="far"] {
    background: var(--red);
  }
  .pace u {
    position: absolute;
    top: -3px;
    bottom: -3px;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--ink);
  }
  .month :global(svg),
  .history :global(svg) {
    width: 17px;
  }
  .feed {
    margin: clamp(20px, 2.2vw, 32px) 2px 0;
  }
  .feed section {
    margin-bottom: 24px;
  }
  .feed :global([data-transaction]) {
    padding-block: 14px;
    gap: 14px;
  }
  .feed :global([data-transaction] + [data-transaction]) {
    border-top: 1px solid var(--press);
    border-radius: 0;
  }
  h2 {
    font-size: clamp(18px, 2.1vw, 22px);
    font-weight: 730;
    letter-spacing: -0.035em;
    justify-content: space-between;
    margin-bottom: 7px;
  }
  h2 span {
    font-size: 15px;
    color: var(--ink-2);
    font-weight: 580;
    letter-spacing: -0.01em;
  }
  .reading h2 {
    margin: 15px 0;
    font-size: clamp(22px, 4vw, 36px);
  }
  .history {
    justify-content: center;
    font-size: 15px;
    min-height: 48px;
    font-weight: 650;
    border-radius: 18px;
    background: var(--press);
  }
  @media (hover: hover) and (pointer: fine) {
    .history:hover {
      border-color: var(--ink-2);
      color: var(--ink);
      background: var(--press);
    }
    .month:hover {
      color: var(--ink);
    }
    .card:hover {
      box-shadow: inset 0 0 0 1px var(--ink-3);
    }
  }
  @media (max-width: 620px) {
    .opening {
      grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
      gap: 0;
      margin-block: 20px 16px;
    }
    .opening :global(.scene) {
      width: 116%;
      margin-left: -10%;
    }
    .feed section {
      margin-bottom: 22px;
    }
    .feed :global([data-transaction]) {
      padding-block: 12px;
      gap: 8px;
    }
    .month {
      font-size: 13px;
      gap: 3px;
    }
    strong {
      margin: 5px 0 0;
    }
  }
</style>
