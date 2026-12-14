<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import { page } from "$app/state";

  import { projectMonth } from "../../../app/month";
  import { setNota, type Live, type Nota } from "./context";
  import { useWide, useReducedMotion } from "./hooks.svelte";
  import { createSaves, sameEnd } from "./saves.svelte";
  import { go, screenAt, screenHref, type Screen } from "./navigation";
  import AppHeader from "./AppHeader.svelte";
  import Reports from "./Reports.svelte";
  import CommandBar from "./CommandBar.svelte";
  import { createChat } from "./chat.svelte";

  import {
    inboxParams,
    inboxPageForTransaction,
    readInboxSelection,
    type InboxChange,
    type InboxSelection,
  } from "./inbox";
  import Notifications from "./Notifications.svelte";

  import Settings from "./Settings.svelte";

  import Inbox from "./Inbox.svelte";
  import Dashboard from "./Dashboard.svelte";
  import SaveErrors from "./SaveErrors.svelte";
  import PayeePanel from "./PayeePanel.svelte";
  import styles from "../../../app/nota/nota.module.css";
  let { live }: { live: Live } = $props();
  const chat = createChat(() => live);
  onDestroy(chat.dispose);
  const media = useWide();
  const reduce = useReducedMotion();
  const wide = $derived(media.current);
  const url = $derived(page.shallow?.url ?? page.url);

  const params = $derived(url.searchParams);
  const base = $derived(live.demo ? "/demo" : "");
  const routePath = $derived(base ? url.pathname.slice(base.length) || "/" : url.pathname);
  const payee = $derived(routePath === "/payee" ? (params.get("name") ?? "") : null);
  const screen = $derived.by(() => {
    const requested = screenAt(routePath, params);
    if (requested === "ask" && live.month !== live.currentMonth) return "reports";
    return requested;
  });
  let requiredOnboarding = $state(untrack(() => live.preferences?.onboarded === false));
  $effect(() => {
    if (live.preferences?.onboarded === false) requiredOnboarding = true;
  });
  const onboarding = $derived(requiredOnboarding || params.get("setup") === "1");
  const selection = $derived(readInboxSelection(params));
  function href(id: Screen) {
    if (id === "daily") return base || "/";
    if (id === "ask") return (base || "/") + "?section=ask";
    return screenHref(id, live.month, selection, base);
  }
  const initialHref = untrack(() => url.href);
  function back() {
    if (url.href !== initialHref) window.history.back();
    else go(href("daily"), true);
  }

  let pushedPayee = false;
  let trigger: HTMLElement | null = null;
  let monthScreen = $state<HTMLElement | null>(null);
  let inboxList = $state<HTMLDivElement | null>(null);
  const inboxPositions = new Map<string, number>();
  const saves = createSaves(() => live);
  const pendingGroups = $derived(saves.pendingGroups);
  const historyPending = $derived(pendingGroups.size > 0);

  let targetTransaction = $state<string | null>(null);
  onDestroy(saves.dispose);
  $effect(() => {
    if (payee !== null) return;
    selectedTransaction = undefined;
    pushedPayee = false;
    const previous = trigger;
    trigger = null;
    if (!previous) return;
    const frame = requestAnimationFrame(() => {
      if (previous.isConnected && document.activeElement === document.body)
        previous.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  });
  function resetInboxScroll(month: string, next: InboxSelection) {
    const key = inboxParams(month, next).toString();
    inboxPositions.delete(key);
    const screen = inboxList;
    if (key === inboxParams(live.month, selection).toString() && screen) screen.scrollTop = 0;
  }
  function monthHref(next: string) {
    return screenHref("inbox", next, { ...selection, page: 1 }, base);
  }
  function showMonth(next: string) {
    const changed = { ...selection, page: 1 };
    resetInboxScroll(next, changed);
    go(screenHref("inbox", next, changed, base));
  }
  function selectMonth(next: string) {
    const changed = { ...selection, page: 1 };
    resetInboxScroll(next, changed);
    go(screenHref(screen, next, changed, base));
    monthScreen?.scrollTo({ top: 0 });
  }
  function changeInbox(change: InboxChange) {
    const next = { ...selection };
    switch (change.kind) {
      case "clear":
        next.page = 1;
        next.query = "";
        next.group = undefined;
        break;
      case "page":
      case "clamp-page":
        next.page = change.page;
        break;
      case "query":
        next.query = change.query;
        next.page = 1;
        break;
    }
    resetInboxScroll(live.month, next);
    go(
      screenHref("inbox", live.month, next, base),
      change.kind === "query" || change.kind === "clamp-page",
    );
  }
  function payeeHref(name: string) {
    const next = inboxParams(live.month, selection);
    if (screen !== "inbox") next.set("section", screen);
    next.set("name", name);
    return `${base}/payee?${next}`;
  }
  let selectedTransaction = $state<Nota["selectedTransaction"]>();
  function openPayee(name: string, transaction?: Nota["selectedTransaction"]) {
    selectedTransaction = transaction;
    const href = payeeHref(name);
    if (payee !== null) {
      go(href, true);
      return;
    }
    trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    pushedPayee = true;
    go(href);
  }
  function closePayee() {
    if (pushedPayee) window.history.back();
    else go(href(screen), true);
  }
  function showTransaction(id: string) {
    const next = inboxPageForTransaction({
      transactions: live.data?.transactions ?? live.home?.transactions ?? [],
      id,
    });
    if (next === null) return;
    go(screenHref("inbox", live.month, { page: next, group: undefined, query: "" }, base));
    targetTransaction = id;
  }
  $effect(() => {
    if (!targetTransaction || payee !== null) return;
    void routePath;
    void selection;
    void screen;
    void live.data;
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById(`nota-${targetTransaction}`);
      if (row) {
        row.scrollIntoView({ block: "center", behavior: reduce.current ? "instant" : "smooth" });
        targetTransaction = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  });
  const data = $derived.by(() => {
    const record = live.data;
    if (!record || !historyPending) return record;
    return projectMonth(record, pendingGroups, live.month, live.today);
  });
  const nota: Nota = {
    get live() {
      return live;
    },
    get data() {
      return data;
    },
    get pendingGroups() {
      return pendingGroups;
    },
    get historyPending() {
      return historyPending;
    },
    get wide() {
      return wide;
    },
    showMonth,
    selectMonth,
    monthHref,
    href,
    openPayee,
    get selectedTransaction() {
      return selectedTransaction;
    },
    payeeHref,
    saveGroup: saves.save,
    undo: saves.undo,
    endPayment: saves.endings.submit,
    ending: (payment) => saves.endings.pending.some((save) => sameEnd(save, payment)),
  };
  setNota(nota);

  function fitKeyboard(node: HTMLElement) {
    const viewport = window.visualViewport;
    if (!viewport) return;
    function fit() {
      if (!viewport || viewport.scale !== 1) return;
      node.style.height = viewport.height + "px";
      node.style.setProperty("--visible-height", viewport.height + "px");
      node.style.top = viewport.offsetTop + "px";
    }
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return {
      destroy() {
        viewport.removeEventListener("resize", fit);
        viewport.removeEventListener("scroll", fit);
      },
    };
  }
</script>

<div class={`${styles.theme} ${styles.root}`} data-sveltekit-preload-data={false}>
  {#if onboarding}
    <main class={styles.onboarding}>
      <p class="wordmark">fud</p>
      <Settings
        onboarding
        onDone={() => {
          requiredOnboarding = false;
          go(base || "/", true);
        }}
      />
    </main>
  {:else}
    <div class="workspace" inert={payee !== null} use:fitKeyboard>
      {#if screen === "ask"}
        <main class="chat" data-screen="ask">
          {#await import("./AskFud.svelte")}
            <p class={styles.lead} role="status">Membuka obrolan…</p>
          {:then module}<module.default {chat} {back} />
          {:catch}<button class={styles.chip} onclick={back}>Obrolan belum termuat. Kembali</button
            >{/await}
        </main>
      {:else}
        <AppHeader {screen} {back} />
        {#key screen}
          <main
            class="page"
            class:list={screen === "inbox"}
            data-screen={screen}
            bind:this={monthScreen}
          >
            <div class="content">
              {#if screen === "inbox"}
                <h1 class={styles.srOnly}>Transaksi</h1>
                <Inbox
                  {selection}
                  onChange={changeInbox}
                  bind:listRef={inboxList}
                  positions={inboxPositions}
                />
              {:else if screen === "settings"}
                <Settings onStart={() => go(href("settings") + "&setup=1")} />
              {:else if screen === "reports" || screen === "trends" || screen === "repeating"}
                <Reports {screen} />
              {:else if !live.data && !(screen === "daily" && live.home)}
                <p class={styles.lead} role="status">
                  {live.data === null
                    ? "Catatan belum dapat dimuat. Coba muat ulang."
                    : "Memuat bulan ini…"}
                </p>
              {:else}
                {#key live.month + live.today}
                  <Dashboard />
                {/key}
              {/if}
            </div>
          </main>
        {/key}
        {#if screen === "daily" && live.month === live.currentMonth && (live.home || live.data)}
          <CommandBar {chat} />
        {/if}
      {/if}
    </div>
    {#if payee !== null}
      <PayeePanel {payee} {closePayee} />
    {/if}
  {/if}
  <div class={styles.notices}>
    <SaveErrors errors={saves.corrections.errors} onRetry={saves.corrections.submit} /><SaveErrors
      errors={saves.endings.errors}
      onRetry={saves.endings.submit}
      action="mengakhiri pembayaran rutin ke"
    />
  </div>
  <Notifications {showTransaction} />
</div>

<style>
  .wordmark {
    font-size: 40px;
    font-weight: 800;
    letter-spacing: -0.075em;
    margin-bottom: 18px;
  }
  .workspace {
    --gutter: clamp(14px, 4vw, 64px);
    --canvas: calc(896px + 2 * var(--gutter));
    display: grid;
    position: relative;
    grid-template-rows: auto minmax(0, 1fr) auto;
    grid-template-columns: minmax(0, 1fr);
    height: 100%;
    padding-bottom: env(safe-area-inset-bottom);
  }
  .chat {
    grid-row: 1/-1;
    min-height: 0;
  }
  .page {
    min-width: 0;
    overflow: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: var(--rule) transparent;
  }
  .content {
    max-width: var(--canvas);
    padding: 0 var(--gutter) 36px;
    margin: auto;
  }
  .list {
    overflow: hidden;
  }
  .list .content {
    height: 100%;
    display: flex;
    flex-direction: column;
    padding-bottom: 0;
  }
  .page[data-screen="settings"] .content,
  .page[data-screen="reports"] .content,
  .page[data-screen="trends"] .content,
  .page[data-screen="repeating"] .content {
    max-width: calc(680px + 2 * var(--gutter));
  }
</style>
