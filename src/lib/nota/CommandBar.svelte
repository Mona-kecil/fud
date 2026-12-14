<script lang="ts">
  import { tick, untrack } from "svelte";
  import { countsInSpent, spentMinor } from "../../../domain/spendingRules";
  import { netAmount, formatUnsignedAmount } from "../../../app/money";
  import { dayLabel, jakartaDate, transactionName, payeeKey } from "../../../app/month";
  import { getNota, categoryLabel, clock } from "./context";
  import { go } from "./navigation";
  import type { Chat } from "./chat.svelte";
  import Icon from "./Icon.svelte";
  import GroupIcon from "./GroupIcon.svelte";
  import QuickQuestions from "./QuickQuestions.svelte";
  import styles from "../../../app/nota/nota.module.css";

  let { chat }: { chat: Chat } = $props();
  const nota = getNota();
  const live = $derived(nota.live);
  const id = $props.id();
  let bar: HTMLDivElement;
  let input: HTMLInputElement;
  let toggle = $state<HTMLButtonElement>();
  let query = $state("");
  let open = $state(false);
  let deferred = $state("");
  let active = $state(0);
  let limit = $state(5);
  const term = $derived(query.trim().toLowerCase());
  const source = $derived(live.home ? live.history : nota.data?.transactions);
  const waiting = $derived(source === undefined || nota.historyPending);
  $effect(() => {
    if (open && term && live.historyStale) live.requestHistory?.();
  });
  const index = $derived(
    (source ?? live.home?.transactions ?? []).map((row) => {
      const label = [
        transactionName(row),
        row.counterparty,
        categoryLabel(row.group),
        dayLabel(jakartaDate(row.occurredAt)),
        clock(row.occurredAt),
      ]
        .join(" ")
        .toLowerCase();
      return { row, label };
    }),
  );
  const matches = $derived.by(() => {
    if (!term) return [];
    const words = term.split(/\s+/);
    const amount = term.replace(/^rp\s*/, "").replace(/[.,\s]/g, "");
    const numeric = /^\d+$/.test(amount) ? Number(amount) : NaN;
    return index
      .filter(
        ({ label, row }) =>
          words.every((word) => label.includes(word)) || numeric === row.amountMinor / 100,
      )
      .map(({ row }) => row);
  });
  const commands = [
    { screen: "inbox", label: "Riwayat lengkap", keys: "histori semua transaksi" },
    { screen: "reports", label: "Ringkasan bulan ini", keys: "laporan kategori" },
    { screen: "trends", label: "Tren pengeluaran", keys: "grafik" },
    { screen: "settings", label: "Pengaturan", keys: "gmail akses ai tema" },
  ] as const;
  const links = $derived(
    term
      ? commands.filter((item) => (item.label + " " + item.keys).toLowerCase().includes(term))
      : [],
  );
  const rows = $derived(matches.slice(0, limit));
  const counted = $derived(matches.filter(countsInSpent));
  const askIndex = $derived(rows.length + links.length);
  const canAsk = $derived(!!live.ask);
  const count = $derived(askIndex + Number(canAsk));
  const selected = $derived(Math.max(0, Math.min(active, count - 1)));
  // A fast Enter should wait for local results before it can trigger a paid request.
  $effect(() => {
    if (!deferred) return;
    if (open && query === deferred && waiting) return;
    const submit = open && deferred === query && !!source;
    deferred = "";
    if (submit) untrack(() => choose(0));
  });
  function showChat(newQuestion = false) {
    deferred = "";
    if (newQuestion) {
      if (chat.pending || chat.loading) return;
      chat.fresh();
      chat.draft = query.trim();
      void chat.send();
    }
    go(nota.href("ask"));
  }
  function choose(index: number) {
    if (!term) {
      showChat();
      return;
    }
    if (!askIndex && waiting && canAsk) {
      deferred = query;
      return;
    }
    deferred = "";
    const row = rows[index];
    if (row) {
      live.markSeen(row._id);
      nota.openPayee(payeeKey(row.counterparty), row);
    } else if (links[index - rows.length]) {
      go(nota.href(links[index - rows.length].screen));
    } else if (canAsk && !waiting && source !== null) showChat(true);
  }
  function close() {
    open = false;
    input.blur();
  }
  async function key(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      document.querySelector('[aria-modal="true"]')
    )
      return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      input.focus();
      input.select();
      open = true;
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      close();
      toggle?.focus({ preventScroll: true });
    } else if (
      event.target === input &&
      term &&
      count &&
      ["ArrowUp", "ArrowDown"].includes(event.key)
    ) {
      event.preventDefault();
      open = true;
      active = (selected + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
      await tick();
      document.getElementById(id + "-" + selected)?.scrollIntoView({ block: "nearest" });
    }
  }
</script>

<svelte:window
  onkeydown={key}
  onpointerdown={(event) => {
    if (
      open &&
      !bar.contains(event.target as Node) &&
      !document.querySelector('[aria-modal="true"]')
    )
      close();
  }}
  onfocusin={(event) => {
    if (
      open &&
      !bar.contains(event.target as Node) &&
      !(event.target as Element).closest('[aria-modal="true"]')
    )
      open = false;
  }}
/>
<div class="dock" bind:this={bar}>
  {#if open}
    <section class="menu" {id} aria-label="Pencarian dan tindakan">
      {#if term}
        <div class="results">
          {#if matches.length}
            <p role="status">
              {counted.length
                ? netAmount(counted.reduce((n, row) => n + spentMinor(row), 0)) +
                  " dari " +
                  counted.length +
                  " transaksi"
                : matches.length + " transaksi, tidak dihitung"} · Bulan ini
            </p>
            {#each rows as row, i (row._id)}
              <button
                id={id + "-" + i}
                class="option"
                class:chosen={i === selected}
                onclick={() => choose(i)}
              >
                <GroupIcon group={row.group} />
                <span class="label"
                  ><strong>{transactionName(row)}</strong><small
                    >{dayLabel(jakartaDate(row.occurredAt), false)} · {clock(row.occurredAt)} · {row.incoming
                      ? "Uang masuk"
                      : row.direction === "credit"
                        ? "pengembalian dana"
                        : categoryLabel(row.group)}</small
                  ></span
                >
                <b
                  >{row.direction === "credit" ? "+" : ""}{formatUnsignedAmount(
                    row.amountMinor,
                    row.currency,
                  )}</b
                >
              </button>
            {/each}
            {#if matches.length > limit}<button class={styles.chip} onclick={() => (limit += 10)}
                >Lihat lainnya</button
              >{/if}
          {/if}
          {#each links as link, i (link.screen)}
            <button
              id={id + "-" + (rows.length + i)}
              class="option"
              class:chosen={selected === rows.length + i}
              onclick={() => go(nota.href(link.screen))}
            >
              <Icon
                name={link.screen === "settings"
                  ? "SettingsIcon"
                  : link.screen === "inbox"
                    ? "ReceiptIcon"
                    : "TrendsIcon"}
              />{link.label}
            </button>
          {/each}
          {#if source === null}<button class={styles.chip} onclick={() => live.requestHistory?.()}
              >Riwayat belum termuat. Coba lagi</button
            >
          {:else if waiting}<p role="status">Memeriksa transaksi…</p>
          {:else if !canAsk && !askIndex}<p role="status">Tidak ada transaksi yang cocok.</p>{/if}
        </div>
        {#if canAsk}
          <button
            aria-label="Tanya AI"
            class="option ask"
            class:chosen={selected === askIndex && !waiting}
            id={id + "-" + askIndex}
            onclick={() => showChat(true)}
            disabled={!!chat.pending || chat.loading}
          >
            <Icon name="Spark" />Tanya AI <span>{query.trim()}</span>
            {#if selected === askIndex && !waiting}<Icon name="Enter" />{/if}
          </button>
        {/if}
      {:else}
        <div class="results">
          <button class="option" onclick={() => showChat()}
            ><Icon name="ChatIcon" />Tanya Fud
            <span>{canAsk ? "Riwayat obrolan" : "Pertanyaan cepat"}</span><Icon
              name="ChevronRight"
            /></button
          >
          <QuickQuestions inline />
        </div>
      {/if}
    </section>
  {/if}
  <form
    onsubmit={(event) => {
      event.preventDefault();
      if (!open && term) open = true;
      else choose(selected);
    }}
  >
    <button type="button" class="chat" aria-label="Buka obrolan" onclick={() => showChat()}
      ><Icon name="ChatIcon" /></button
    >
    <input
      type="search"
      bind:this={input}
      bind:value={query}
      placeholder="Cari transaksi atau tanya Fud"
      aria-label="Tanya Fud atau cari transaksi"
      maxlength="500"
      aria-controls={open ? id : undefined}
      aria-describedby={open && term && count ? id + "-" + selected : undefined}
      autocomplete="off"
      enterkeyhint="go"
      onfocus={() => (open = true)}
      onclick={() => (open = true)}
      oninput={() => {
        open = true;
        deferred = "";
        active = 0;
        limit = 5;
      }}
    />
    {#if term}
      <button
        type="button"
        aria-label="Hapus pencarian"
        onclick={() => {
          query = "";
          open = true;
          input.focus();
        }}><Icon name="CloseIcon" /></button
      >
      {#if count}
        <button
          class="primary"
          type="submit"
          aria-label={selected === askIndex ? "Tanya Fud" : "Buka hasil"}
          disabled={selected === askIndex &&
            (source === null || !!chat.pending || chat.loading || !!deferred)}
        >
          <Icon name={selected === askIndex ? "Send" : "ChevronRight"} />
        </button>
      {/if}
    {:else}
      <button
        bind:this={toggle}
        class="toggle"
        type="button"
        aria-expanded={open}
        aria-label="Contoh pertanyaan"
        onclick={() => (open = !open)}><Icon name="ChevronRight" /></button
      >
    {/if}
  </form>
</div>

<style>
  .dock {
    position: relative;
    width: calc(100% - 2 * var(--gutter));
    max-width: 896px;
    min-width: 0;
    margin: 8px auto clamp(10px, 2vh, 22px);
    z-index: 2;
  }
  form,
  .menu {
    background: var(--raised);
    border: 1px solid var(--rule);
    box-shadow:
      0 5px 16px var(--shadow),
      0 1px 3px var(--shadow);
    border-radius: 22px;
  }
  form {
    display: flex;
    align-items: center;
    padding: 5px;
    gap: 4px;
  }
  form:focus-within {
    border-color: var(--ink-2);
  }
  input {
    min-width: 0;
    flex: 1;
    height: 44px;
    outline: none !important;
    font-size: 16px;
  }
  input::placeholder {
    opacity: 1;
    color: var(--ink-2);
  }
  input::-webkit-search-cancel-button {
    display: none;
  }
  button {
    cursor: pointer;
    min-height: 44px;
    touch-action: manipulation;
  }
  button:disabled {
    cursor: default;
    opacity: 0.55;
  }
  form button {
    border-radius: 15px;
    width: 44px;
    display: grid;
    place-items: center;
    color: var(--ink-2);
  }
  .chat {
    color: var(--g-wallets);
  }
  .primary {
    background: var(--yellow);
    color: var(--on-yellow);
  }
  .toggle :global(svg) {
    transform: rotate(-90deg);
  }
  .toggle[aria-expanded="true"] :global(svg) {
    transform: rotate(90deg);
  }
  .menu {
    position: absolute;
    bottom: calc(100% + 8px);
    inset-inline: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    padding: 7px;
    max-height: min(448px, calc(100% + 46dvh), calc(var(--visible-height, 100dvh) - 100px));
  }
  .results {
    overflow: auto;
    overscroll-behavior: contain;
    min-height: 0;
    scrollbar-width: thin;
    padding: 0 2px;
  }
  p {
    color: var(--ink-2);
    font-size: 13px;
    padding: 8px 12px;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 52px;
    text-align: left;
    padding: 10px 13px;
    border-radius: 14px;
    font-size: 15px;
    font-weight: 640;
  }
  .option :global(svg) {
    flex: none;
    width: 21px;
  }
  .option span {
    flex: 1;
    min-width: 0;
  }
  .option span:not(.label),
  small,
  strong {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .option span:not(.label),
  small {
    font-size: 13px;
    color: var(--ink-2);
    font-weight: 480;
  }
  .option span:not(.label) {
    text-align: right;
  }
  strong {
    font-weight: 650;
  }
  b {
    font-weight: 650;
    font-size: 14px;
    font-variant-numeric: tabular-nums;
  }
  .chosen {
    background: var(--press);
  }
  .ask {
    flex: none;
    color: var(--g-wallets);
  }
  .ask.chosen {
    background: var(--daily);
    color: var(--ink);
  }
  .ask span:not(.label) {
    text-align: left;
  }
  button:active {
    background: var(--press);
  }
  @media (hover: hover) and (pointer: fine) {
    button:not(:disabled):hover {
      background: var(--press);
    }
  }
  @media (max-width: 500px) {
    .option {
      padding: 9px;
      gap: 8px;
    }
    form {
      gap: 0;
      padding: 4px;
    }
    input::placeholder {
      font-size: 14px;
    }
    .option small {
      font-size: 12px;
    }
    .option b {
      font-size: 13px;
    }
  }
</style>
