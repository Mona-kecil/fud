<script lang="ts">
  import { ChatComposer, ChatMessage, ChatThread } from "@ruckc/truss-chat";
  import "@ruckc/truss-ui/tokens.css";
  import { tick, untrack } from "svelte";
  import { resolve } from "$app/paths";
  import type { Chat } from "./chat.svelte";
  import { getNota } from "./context";
  import { go, inPlace } from "./navigation";
  import Icon from "./Icon.svelte";
  import DailyMascot from "./DailyMascot.svelte";
  import AskReply from "./AskReply.svelte";
  import QuickQuestions from "./QuickQuestions.svelte";
  import ChatProgress from "./ChatProgress.svelte";
  import styles from "../../../app/nota/nota.module.css";

  let { chat, back }: { chat: Chat; back: () => void } = $props();
  const nota = getNota();
  const access = $derived(nota.live.ask);
  const enabled = $derived(access && access.mode !== "off");
  const busy = $derived(!!chat.pending || chat.loading);
  let history = $state(false);
  let confirm = $state(false);
  let pane: HTMLDivElement;
  let composer = $state<ReturnType<typeof ChatComposer>>();
  let follow = $state(true);
  const date = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
  });
  const settings = $derived(nota.href("settings") + "#akses-ai");
  let now = $state(Date.now());
  const visible = $derived(access ? chat.turns.filter((turn) => turn.expiresAt > now) : []);
  const sessions = $derived(chat.threads.filter((t) => t.titleExpiresAt > now));
  $effect(() => {
    const next = Math.min(
      ...visible.map((t) => t.expiresAt),
      ...sessions.map((t) => t.titleExpiresAt),
    );
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(
      () => {
        now = Date.now();
        if (chat.threads.some((t) => t.titleExpiresAt <= now)) void chat.list();
      },
      Math.min(2_000_000_000, Math.max(0, next - Date.now())),
    );
    return () => clearTimeout(timer);
  });

  const hasHistory = $derived(!!access?.conversations);
  $effect(() => {
    if (hasHistory) untrack(() => void chat.list());
  });
  function send(question: string) {
    follow = true;
    confirm = false;
    void chat.send(question);
    composer?.focus({ preventScroll: true });
  }
  function newChat() {
    if (busy) return;
    chat.fresh();
    history = false;
    confirm = false;
    follow = true;
    void tick().then(() => composer?.focus({ preventScroll: true }));
  }
  async function earlier() {
    const messages = pane.querySelector('[role="log"]')!;
    follow = false;
    const height = messages.scrollHeight;
    if (chat.thread) await chat.open(chat.thread, true);
    await tick();
    if (messages.isConnected) messages.scrollTop += messages.scrollHeight - height;
  }
  function open(id: string) {
    history = false;
    confirm = false;
    follow = true;
    void chat.open(id);
  }
</script>

<div class="layout" class:history>
  <header>
    <button
      class={styles.iconButton}
      aria-label="Kembali"
      onclick={() => (history ? (history = false) : back())}><Icon name="ChevronLeft" /></button
    >
    <h1>{history ? "Riwayat obrolan" : "Tanya Fud"}</h1>
    {#if access}
      <button
        class="compact {styles.iconButton}"
        aria-label="Riwayat obrolan"
        aria-expanded={history}
        onclick={() => (history = !history)}><Icon name="History" /></button
      >
      <button class={styles.iconButton} aria-label="Obrolan baru" disabled={busy} onclick={newChat}
        ><Icon name="New" /></button
      >
    {/if}
  </header>
  {#if access}
    <aside aria-label="Riwayat obrolan">
      <div class="heading">
        <h2>Riwayat</h2>
        {#if chat.days}<span>{chat.days === 3 ? "3 hari" : "1 tahun"}</span>{/if}
      </div>
      {#each sessions as item (item.thread)}
        <button
          class="thread"
          aria-current={chat.thread === item.thread ? "true" : undefined}
          disabled={busy}
          onclick={() => open(item.thread)}
        >
          <span>{item.title}</span><time datetime={new Date(item.updatedAt).toISOString()}
            >{date.format(item.updatedAt)}</time
          >
        </button>
      {:else}
        <p class="hint">
          {chat.listing ? "Memuat obrolan…" : chat.historyError || "Belum ada obrolan."}
        </p>
      {/each}
      {#if chat.historyError || chat.more}
        <button
          class={styles.chip}
          disabled={chat.listing}
          onclick={() => void chat.list(!chat.historyError)}
          >{chat.historyError ? "Muat ulang" : "Lihat lainnya"}</button
        >
      {/if}
    </aside>
  {/if}
  <div class="pane" bind:this={pane} class:alone={!access}>
    {#if !visible.length && !chat.pending && !chat.loading && !chat.failure}
      <div class="start">
        <section class="empty">
          <div class="portrait"><DailyMascot mood="active" /></div>
          <h2>Mulai dari mana?</h2>
          <QuickQuestions />
        </section>
      </div>
    {:else}
      <ChatThread bind:follow label="Obrolan dengan Fud" jumpLabel="Ke pesan terbaru">
        <div class="inner">
          {#if chat.thread}
            <div class="actions">
              {#if chat.earlier}<button class={styles.chip} disabled={busy} onclick={earlier}
                  >Pesan sebelumnya</button
                >{/if}
              {#if confirm}
                <span>Hapus obrolan ini?</span>
                <button class={styles.chip} onclick={() => (confirm = false)}>Batal</button>
                <button
                  class={styles.button}
                  data-danger=""
                  disabled={busy}
                  onclick={() => {
                    confirm = false;
                    void chat.remove();
                  }}>Hapus</button
                >
              {:else}
                <button
                  class={styles.iconButton}
                  disabled={busy}
                  aria-label="Hapus obrolan"
                  onclick={() => (confirm = true)}><Icon name="Trash" /></button
                >
              {/if}
            </div>
          {/if}
          {#if chat.loading}<p role="status" class="hint">Memuat obrolan…</p>{/if}
          {#each visible as turn (turn.id)}
            <ChatMessage role="user" label="Kamu" plain text={turn.question} />
            <div class="answer">
              <div class="avatar"><DailyMascot mood="new" /></div>
              <ChatMessage label="Fud" announce={chat.latest === turn.id}
                ><AskReply result={turn.result} /></ChatMessage
              >
            </div>
          {/each}
          {#if chat.pending}
            <ChatMessage role="user" label="Kamu" plain text={chat.pending} />
            <div class="answer">
              <div class="avatar"><DailyMascot mood="above" /></div>
              <ChatProgress steps={chat.steps} />
            </div>
          {/if}
        </div>
      </ChatThread>{/if}
    <div class="foot">
      {#if chat.failure || chat.historyError}<p class="notice" role="alert">
          {chat.failure || chat.historyError}
        </p>{/if}
      {#if access}
        {#if !enabled}
          <p class="notice">
            Izinkan DeepSeek di <a href={resolve(settings)} onclick={inPlace(() => go(settings))}
              >Pengaturan</a
            > untuk bertanya.
          </p>
        {/if}
        <ChatComposer
          bind:this={composer}
          bind:value={chat.draft}
          onsend={send}
          {busy}
          disabled={!enabled}
          inputAttrs={{ maxlength: 500, autocomplete: "off" }}
          maxRows={5}
          label="Pesan untuk Fud"
          sendLabel="Kirim pertanyaan"
          placeholder={visible.length ? "Tanya lagi…" : "Tulis pertanyaan…"}
        />
      {/if}
    </div>
  </div>
</div>

<style>
  .layout {
    --tr-primary: var(--yellow);
    --tr-on-primary: var(--on-yellow);
    --tr-primary-container: var(--daily);
    --tr-on-primary-container: var(--ink);
    --tr-on-surface: var(--ink);
    --tr-on-surface-variant: var(--ink-2);
    --tr-surface: var(--raised);
    --tr-surface-container: var(--press);
    --tr-surface-container-high: var(--press);
    --tr-outline-variant: var(--rule);
    --tr-placeholder: var(--ink-2);
    --tr-control-h: 44px;
    --tr-text-sm: 14px;
    --tr-radius-lg: 20px;
    --tr-space-2: 10px;
    --tr-space-3: 16px;
    --tr-font-sans: var(--nota-sans), sans-serif;

    height: 100%;
    margin: auto;
    max-width: 1120px;
    padding-inline: var(--gutter);
    display: grid;
    grid-template-columns: 250px minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    column-gap: clamp(18px, 3vw, 52px);
  }
  header,
  .heading,
  .thread,
  .actions {
    display: flex;
    align-items: center;
  }
  header {
    grid-column: 1/-1;
    gap: 6px;
    padding: calc(env(safe-area-inset-top) + 10px) 0 12px;
    margin: 0 -9px;
  }
  h1,
  h2 {
    font-size: 21px;
    font-weight: 760;
    letter-spacing: -0.04em;
  }
  h1 {
    margin-right: auto;
  }
  .compact {
    display: none;
  }
  aside {
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: var(--rule) transparent;
    padding: 10px 10px 18px;
    background: var(--raised);
    border: 1px solid var(--rule);
    border-radius: 22px;
    margin-bottom: 20px;
  }
  .heading,
  .thread {
    gap: 10px;
    justify-content: space-between;
    padding: 12px;
  }
  .heading h2 {
    font-size: 17px;
  }
  .thread {
    cursor: pointer;
    text-align: left;
    font-size: 14px;
    min-height: 48px;
    border-radius: 12px;
    width: 100%;
    font-weight: 560;
  }
  .thread span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  time,
  .heading span {
    font-size: 12px;
    color: var(--ink-2);
    flex: none;
  }
  .thread[aria-current] {
    background: var(--daily);
  }
  .hint,
  .notice {
    font-size: 14px;
    color: var(--ink-2);
    padding: 10px 12px;
    line-height: 1.5;
  }
  .notice a {
    text-decoration: underline;
    font-weight: 700;
  }
  .notice[role="alert"] {
    color: var(--red);
  }
  .pane {
    min-width: 0;
    min-height: 0;
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
  }
  .alone {
    grid-column: 1/-1;
  }
  .inner {
    display: flex;
    flex-direction: column;
  }
  .inner,
  .foot {
    width: 100%;
    max-width: 680px;
    margin-inline: auto;
    padding-inline: 5px;
  }
  .foot {
    padding-bottom: clamp(10px, 2vh, 22px);
    padding-top: 8px;
  }
  .actions {
    justify-content: flex-end;
    gap: 12px;
    color: var(--ink-2);
    font-size: 14px;
  }
  .actions :global(svg) {
    width: 18px;
  }
  .start {
    overflow: auto;
    overscroll-behavior: contain;
  }
  .empty {
    margin: clamp(6px, 6vh, 72px) auto 0;
    max-width: 480px;
  }
  .portrait {
    width: 84px;
    margin: auto;
  }
  .empty h2 {
    font-size: 26px;
    text-align: center;
    margin: 6px 0 20px;
  }
  .pane :global(.content) {
    padding: 0;
  }
  .pane :global(.tr-visually-hidden) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .inner :global(.msg[data-role="user"]) {
    margin: 12px 0 18px auto;
  }
  .inner :global(.md ul) {
    list-style: disc;
  }
  .inner :global(.md ol) {
    list-style: decimal;
  }
  .inner :global(.md strong) {
    font-weight: 740;
  }
  .inner :global(.cs .icon) {
    color: var(--g-wallets);
  }
  .answer {
    display: grid;
    grid-template-columns: 40px minmax(0, 1fr);
    gap: 12px;
    align-items: start;
    margin-bottom: 30px;
  }
  .avatar {
    width: 40px;
  }
  .answer > :global(:nth-child(2)) {
    min-width: 0;
    padding-top: 5px;
  }
  .foot :global(.composer) {
    background: var(--raised);
    padding: 7px;
    border: 1px solid var(--rule);
    box-shadow: 0 3px 14px var(--shadow);
    border-radius: 23px;
  }
  .foot :global(.composer:focus-within) {
    border-color: var(--ink-2);
  }
  .foot :global(.tr-control) {
    display: flex;
    padding-block: 10px;
  }
  .foot :global(textarea) {
    font-size: 16px;
    line-height: 1.5;
    outline: none !important;
  }
  .foot :global(.tr-btn) {
    border-radius: 16px;
    width: 44px;
    height: 44px;
    background: var(--yellow);
    color: var(--on-yellow);
  }
  .foot :global(.tr-btn:disabled) {
    background: var(--press);
    color: var(--ink-2);
  }
  button {
    touch-action: manipulation;
  }
  @media (hover: hover) and (pointer: fine) {
    .thread:not([aria-current]):hover {
      background: var(--press);
    }
  }
  @media (max-width: 800px) {
    .layout {
      --tr-primary: var(--yellow);
      --tr-on-primary: var(--on-yellow);
      --tr-primary-container: var(--daily);
      --tr-on-primary-container: var(--ink);
      --tr-on-surface: var(--ink);
      --tr-on-surface-variant: var(--ink-2);
      --tr-surface: var(--raised);
      --tr-surface-container: var(--press);
      --tr-surface-container-high: var(--press);
      --tr-outline-variant: var(--rule);
      --tr-placeholder: var(--ink-2);
      --tr-control-h: 44px;
      --tr-text-sm: 14px;
      --tr-radius-lg: 20px;
      --tr-space-2: 10px;
      --tr-space-3: 16px;
      --tr-font-sans: var(--nota-sans), sans-serif;

      grid-template-columns: minmax(0, 1fr);
    }
    .compact {
      display: grid;
    }
    aside,
    .history .pane {
      display: none;
    }
    .history aside {
      display: block;
    }
    .avatar {
      width: 30px;
    }
    .answer {
      grid-template-columns: 30px minmax(0, 1fr);
      gap: 8px;
    }
    .answer > :global(:nth-child(2)) {
      padding-top: 1px;
    }
    .inner,
    .foot {
      padding-inline: 1px;
    }
    .start {
      overflow: auto;
      overscroll-behavior: contain;
    }
    .empty {
      margin-top: 6px;
    }
    .empty h2 {
      font-size: 23px;
    }
    .portrait {
      width: 68px;
    }
  }
</style>
