<script lang="ts">
  import { CallLimitError } from "../../../app/data";
  import { tick } from "svelte";
  import { resolve } from "$app/paths";
  import type { AskResult } from "../../../domain/ask";
  import { countsInSpent, spentMinor } from "../../../domain/spendingRules";
  import { netAmount } from "../../../app/money";
  import { transactionName } from "../../../app/month";
  import { answerSpending, questions, type Question } from "../../../app/spendingAnswers";
  import { go, inPlace } from "./navigation";
  import TransactionRow from "./TransactionRow.svelte";
  import DailyMascot from "./DailyMascot.svelte";
  import AskReply from "./AskReply.svelte";
  import Icon from "./Icon.svelte";
  import { getNota, groupLabel } from "./context";
  import styles from "../../../app/nota/nota.module.css";
  let { inline = false, active = $bindable(false) }: { inline?: boolean; active?: boolean } =
    $props();
  const nota = getNota();
  const day = $derived(Number(nota.live.today.slice(8)));
  const prompts = $derived(
    questions.filter(({ id }) => (id !== "week" || day >= 14) && (id !== "yesterday" || day >= 2)),
  );
  let examples = $state(false);
  let expanded = $state<Question>();
  let examplesButton = $state<HTMLButtonElement>();
  const prefix = $props.id();
  let query = $state("");
  let limit = $state(10);
  let busy = $state(false);
  let error = $state(false);
  let limited = $state(false);
  let denied = $state(false);
  let response = $state<AskResult>();
  // Typing filters the loaded record by a plain, case-insensitive match on the name.
  const term = $derived(query.trim().toLowerCase());
  const source = $derived(
    nota.live.home
      ? nota.live.history
        ? { ...nota.live.home, transactions: nota.live.history }
        : nota.live.history
      : nota.data,
  );
  $effect(() => {
    if ((expanded || term) && nota.live.historyStale) nota.live.requestHistory?.();
  });
  $effect(() => {
    active = term !== "";
  });
  const found = $derived(
    source && term
      ? source.transactions.filter((row) =>
          (transactionName(row) + " " + row.counterparty).toLowerCase().includes(term),
        )
      : [],
  );
  const counted = $derived(found.filter(countsInSpent));
  const local = $derived(
    source && expanded ? answerSpending(expanded, source, nota.live.today, groupLabel) : undefined,
  );
  const settled = $derived(!busy && !response && !error && !limited && !denied);

  function reset() {
    expanded = undefined;
    response = undefined;
    error = false;
    limited = false;
    denied = false;
  }
  async function submit() {
    const send = nota.live.ask;
    const question = query.trim();
    if (!question || !send || busy) return;
    reset();
    examples = false;
    if (send.mode === "off") {
      denied = true;
      return;
    }
    busy = true;
    try {
      response = await send.send(question);
    } catch (cause) {
      if (cause instanceof CallLimitError) limited = true;
      else error = true;
    } finally {
      busy = false;
    }
  }
  function toggleExamples() {
    examples = !examples;
    expanded = undefined;
  }

  async function toggleAnswer(id: Question, trigger: HTMLButtonElement) {
    if (busy) return;
    const opening = expanded !== id;
    reset();
    if (!opening) return;
    expanded = id;
    limit = 3;
    await tick();
    if (expanded !== id || !trigger.isConnected) return;
    // Keep the selected question in view when the previous answer above it closes.
    trigger.scrollIntoView({ block: "nearest" });
    document.getElementById(prefix + id + "-summary")?.scrollIntoView({ block: "nearest" });
  }

  function escape(event: KeyboardEvent) {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      document.querySelector('[aria-modal="true"]')
    )
      return;
    if (expanded) {
      const trigger = document.getElementById(prefix + expanded);
      expanded = undefined;
      trigger?.focus();
    } else if (inline && examples) {
      toggleExamples();
      examplesButton?.focus();
    } else return;
    event.preventDefault();
  }
</script>

<svelte:window onkeydown={escape} />

{#if !inline}<h1 class={styles.screenTitle}>Tanya Fud</h1>{/if}
<form
  onsubmit={(event) => {
    event.preventDefault();
    void submit();
  }}
>
  <Icon name="ChatIcon" />
  <input
    type="search"
    aria-label="Tanya Fud atau cari transaksi"
    placeholder={inline ? "Tanya Fud atau cari transaksi" : "Berapa habis di Kopi?"}
    maxlength="500"
    enterkeyhint={nota.live.ask ? "send" : "search"}
    bind:value={query}
    disabled={busy}
    oninput={() => {
      reset();
      limit = 10;
      examples = false;
    }}
  />
  {#if inline && !query.trim()}
    <button
      type="button"
      class="examples"
      bind:this={examplesButton}
      aria-controls={prefix + "-questions"}
      aria-expanded={examples}
      onclick={toggleExamples}
      aria-label="Contoh pertanyaan"><Icon name="ChevronRight" /></button
    >
  {:else if query.trim() && nota.live.ask}<button
      type="submit"
      aria-label="Tanya Fud"
      disabled={busy}><Icon name="ChevronRight" /></button
    >
  {/if}
</form>
{#if term}
  {@render agent()}
  {#if settled}
    {@render matches()}
  {/if}
  <button
    class={styles.chip}
    disabled={busy}
    onclick={() => {
      reset();
      query = "";
    }}>{inline ? "Kembali ke riwayat" : "Hapus pencarian"}</button
  >
{/if}

<div class="prompts" id={prefix + "-questions"} hidden={inline && !examples}>
  {#if !inline || examples}
    {#each prompts as prompt (prompt.id)}
      {@const open = expanded === prompt.id}
      <div class="question" class:open>
        <button
          class="trigger"
          id={prefix + prompt.id}
          aria-expanded={open}
          aria-controls={prefix + prompt.id + "-answer"}
          disabled={busy}
          onclick={(event) => toggleAnswer(prompt.id, event.currentTarget)}
        >
          {prompt.label}<Icon name="ChevronRight" />
        </button>
        <div class="details" id={prefix + prompt.id + "-answer"} hidden={!open}>
          {#if open}{@render example()}{/if}
        </div>
      </div>
    {/each}
  {/if}
</div>

{#snippet agent()}
  {#if busy}
    <div class="reply" role="status" aria-busy="true">
      {#if !inline}<div class="friend"><DailyMascot mood="quiet" /></div>{/if}
      Mencari jawaban…
    </div>
  {:else if response}
    <div class="reply" role="status">
      {#if !inline}<div class="friend"><DailyMascot mood="new" /></div>{/if}
      <AskReply result={response} />
    </div>
    <button class={styles.chip} onclick={reset}>Kembali ke hasil pencarian</button>
  {:else if error}
    <div class="reply" role="alert">Fud belum bisa menjawab. Coba lagi.</div>
  {:else if limited}
    <p class="note" role="status">Batas AI tercapai. Hasil di bawah berasal dari catatanmu.</p>
    {@render matches()}
  {:else if denied}
    <p class="note" role="status">
      Izinkan DeepSeek di <a
        href={resolve(nota.href("settings") + "#akses-ai")}
        onclick={inPlace(() => go(nota.href("settings") + "#akses-ai"))}>Pengaturan</a
      > untuk bertanya.
    </p>
    {@render matches()}
  {/if}
{/snippet}

{#snippet matches()}
  {#if source === null}
    <button class={styles.chip} onclick={() => nota.live.requestHistory?.()}
      >Riwayat belum termuat. Coba lagi</button
    >
  {:else if !source || nota.historyPending}
    <p class="note" role="status">Memperbarui pengeluaran…</p>
  {:else if !found.length}
    <p class="note" role="status">Tidak ada transaksi yang cocok.</p>
  {:else}
    <p class="note" role="status">
      {counted.length
        ? `${netAmount(counted.reduce((sum, row) => sum + spentMinor(row), 0))} dari ${counted.length} transaksi.`
        : `${found.length} transaksi, tidak dihitung.`}
    </p>
    {#each found.slice(0, limit) as transaction (transaction._id)}
      <TransactionRow {transaction} recent anchor />
    {/each}
    {#if found.length > limit}<button class={styles.chip} onclick={() => (limit += 10)}
        >Lihat lainnya</button
      >{/if}
  {/if}
{/snippet}

{#snippet example()}
  <div class="reply" id={expanded ? prefix + expanded + "-summary" : undefined} role="status">
    {#if !inline && !expanded}<div class="friend"><DailyMascot mood="usual" /></div>{/if}
    {#if source === null}<button class={styles.chip} onclick={() => nota.live.requestHistory?.()}
        >Riwayat belum termuat. Coba lagi</button
      >
    {:else if !source || nota.historyPending}Memperbarui pengeluaran…
    {:else}{local?.text}{/if}
  </div>
  {#if local && !nota.historyPending}
    {#if expanded === "month"}
      <a
        class={styles.chip}
        href={resolve(nota.href("reports"))}
        onclick={inPlace(() => go(nota.href("reports")))}>Lihat ringkasan bulan ini</a
      >
    {:else}
      {#each local.transactions.slice(0, limit) as transaction (transaction._id)}
        <TransactionRow {transaction} recent anchor={!inline} />
      {/each}
      {#if local.transactions.length > limit}<button
          class={styles.chip}
          onclick={() => (limit += 10)}>Lihat lainnya</button
        >{/if}
    {/if}
  {/if}
{/snippet}

<style>
  form,
  .trigger {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  form {
    padding: 6px 7px 6px 16px;
    margin: 22px 0;
    background: var(--raised);
    border-radius: 24px;
    border: 1px solid var(--rule);
  }
  form > :global(svg) {
    color: var(--g-wallets);
    flex: none;
  }
  form input::placeholder {
    color: var(--ink-2);
    opacity: 1;
  }
  form {
    box-shadow: 0 3px 8px color-mix(in srgb, var(--shadow) 40%, transparent);
  }
  @media (max-width: 480px) {
    form {
      padding: 4px 4px 4px 12px;
      gap: 5px;
      margin-block: 12px;
      border-radius: 18px;
    }
    form input::placeholder {
      font-size: 14px;
    }
    form > :global(svg) {
      width: 20px;
    }
  }
  @media (max-width: 352px) {
    form > :global(svg) {
      display: none;
    }
  }
  form:focus-within {
    border-color: var(--ink-2);
  }
  form input {
    min-width: 0;
    flex: 1;
    min-height: 44px;
    font-size: 16px;
    outline: none !important;
  }
  form .examples {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    color: var(--ink);
  }
  .examples :global(svg),
  .trigger :global(svg) {
    transform: rotate(90deg);
    flex: none;
  }
  .examples[aria-expanded="true"] :global(svg),
  .open .trigger :global(svg) {
    transform: rotate(-90deg);
  }
  form button[type="submit"] {
    width: 44px;
    height: 44px;
    background: var(--yellow);
    color: var(--on-yellow);
    display: grid;
    place-items: center;
    border-radius: 50%;
  }
  button {
    cursor: pointer;
    touch-action: manipulation;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .trigger {
    font-size: 16px;
    text-align: left;
    width: 100%;
    justify-content: space-between;
    padding: 14px 16px;
    min-height: 56px;
    font-weight: 600;
    border-radius: 12px;
  }
  .question {
    border-radius: 18px;
  }
  .open {
    background: var(--press);
  }
  .open .trigger {
    font-weight: 720;
  }
  .trigger:active,
  .examples:active {
    background: var(--press);
  }
  .details {
    padding: 0 16px 12px;
  }
  .details .reply {
    background: none;
    padding: 0;
    border-radius: 0;
    font-weight: 500;
    font-size: 16px;
    line-height: 1.55;
    margin: 0 0 6px;
    color: var(--ink-2);
  }
  .trigger :global(svg) {
    width: 17px;
    color: var(--ink-2);
  }
  .reply {
    display: flow-root;
    background: var(--daily);
    border-radius: 24px;
    padding: clamp(18px, 3vw, 30px);
    margin-bottom: 12px;
    font-size: clamp(19px, 2.3vw, 25px);
    font-weight: 680;
    letter-spacing: -0.025em;
    line-height: 1.5;
    overflow-wrap: anywhere;
    white-space: pre-line;
  }
  .friend {
    float: right;
    width: clamp(68px, 12vw, 100px);
    margin-left: 15px;
  }
  .note {
    font-size: 14px;
    line-height: 1.55;
    color: var(--ink-2);
    margin: 20px 0;
    display: block;
    font-weight: 450;
    letter-spacing: 0;
  }
  .note a {
    color: inherit;
    font-weight: 650;
    text-decoration: underline;
  }
  @media (hover: hover) and (pointer: fine) {
    .trigger[aria-expanded="false"]:hover,
    .examples:hover {
      background: var(--press);
    }
  }
</style>
