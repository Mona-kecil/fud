<script lang="ts">
  import { resolve } from "$app/paths";
  import { onMount, untrack } from "svelte";
  import { page } from "$app/state";
  import { cubicBezier } from "motion";
  import type { GroupId } from "../../../domain/groups";
  import { defaultPreferences } from "../../../domain/preferences";
  import { formatUnsignedAmount } from "../../../app/money";
  import { signOut } from "../../../app/snapshot";
  import { projectMonth, transactionName, type GroupSave } from "../../../app/month";
  import { setNota, views, type Live, type Nota, type SheetOptions, type Tab } from "./context";
  import { usePreference, useWide, useReducedMotion } from "./hooks.svelte";
  import { createSaves, sameEnd } from "./saves.svelte";
  import { go, inPlace, tabAt, tabHref, phoneHref, tabs, phoneTabs } from "./navigation";
  import {
    inboxParams,
    inboxPageForTransaction,
    readInboxSelection,
    type InboxChange,
    type InboxSelection,
  } from "./inbox";
  import { toastEvent } from "./toast";
  import Icon from "./Icon.svelte";
  import GroupSheet from "./GroupSheet.svelte";
  import Settings from "./Settings.svelte";
  import Emails from "./Emails.svelte";
  import Inbox from "./Inbox.svelte";
  import MonthSelect from "./MonthSelect.svelte";
  import Answer from "./Answer.svelte";
  import BigSlip from "./BigSlip.svelte";
  import Days from "./Days.svelte";
  import DecisionSlip from "./DecisionSlip.svelte";
  import MonthBar from "./MonthBar.svelte";
  import PaceSlip from "./PaceSlip.svelte";
  import RepeatingSlip from "./RepeatingSlip.svelte";
  import TotalSlip from "./TotalSlip.svelte";
  import SaveErrors from "./SaveErrors.svelte";
  import PayeeView from "./PayeeView.svelte";
  import Trends from "./Trends.svelte";
  import WhereSlip from "./WhereSlip.svelte";
  import styles from "../../../app/nota/nota.module.css";
  let { live, initialView = null }: { live: Live; initialView?: string | null } = $props();
  const media = useWide();
  const reduce = useReducedMotion();
  const wide = $derived(media.current);
  const url = $derived(page.shallow?.url ?? page.url);
  const params = $derived(url.searchParams);
  const base = $derived(live.demo ? "/demo" : "");
  const routePath = $derived(base ? url.pathname.slice(base.length) || "/" : url.pathname);
  const payee = $derived(routePath === "/payee" ? (params.get("name") ?? "") : null);
  const routeTab = $derived(tabAt(routePath));
  let under = $state<Tab>(untrack(() => routeTab ?? "month"));
  $effect(() => {
    if (routeTab !== null) under = routeTab;
  });
  const tab = $derived(routeTab ?? under);
  let requiredOnboarding = $state(untrack(() => live.preferences?.onboarded === false));
  $effect(() => {
    if (live.preferences?.onboarded === false) requiredOnboarding = true;
  });
  const onboarding = $derived(requiredOnboarding || params.get("setup") === "1");
  const preference = untrack(() =>
    usePreference(base ? "demo.nota.view" : "nota.view", views, "tally", initialView),
  );
  let filtered = $state<{ month: string; group: GroupId | null }>();
  const selection = $derived(readInboxSelection(params));
  const filter = $derived(
    wide ? (filtered?.month === live.month ? filtered.group : undefined) : selection.group,
  );
  const phoneTab = $derived(
    tab === "trends"
      ? "trends"
      : tab === "settings" || tab === "emails"
        ? "settings"
        : (phoneTabs.find((item) => item.section && item.section === params.get("section"))?.id ??
          "inbox"),
  );
  let pushedPayee = false;
  let monthScreen = $state<HTMLElement | null>(null);
  let inboxList = $state<HTMLDivElement | null>(null);
  const inboxPositions = new Map<string, number>();
  const saves = createSaves(() => live);
  const pendingGroups = $derived(saves.pendingGroups);
  const historyPending = $derived(pendingGroups.size > 0);
  let sheetOptions = $state<SheetOptions>({});
  let targetTransaction = $state<string | null>(null);
  let start = $state<{ x: number; y: number; time: number } | null>(null);
  let drag = $state(0);
  let messages = $state<{ id: string; message: string; transaction?: string; amount?: string }[]>(
    [],
  );
  const toasted = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  function dismiss(id: string) {
    messages = messages.filter((message) => message.id !== id);
  }
  function notify(message: string, transaction?: string, amount?: string) {
    const id = crypto.randomUUID();
    messages = [...messages, { id, message, transaction, amount }];
    const timer = setTimeout(() => {
      dismiss(id);
      timers.delete(timer);
    }, 5000);
    timers.add(timer);
  }
  onMount(() => {
    const success = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === "string") notify(event.detail);
    };
    window.addEventListener(toastEvent, success);
    return () => {
      saves.dispose();
      window.removeEventListener(toastEvent, success);
      for (const timer of timers) clearTimeout(timer);
    };
  });
  $effect(() => {
    for (const id of live.unseen) {
      if (toasted.has(id)) continue;
      const transaction = live.data?.transactions.find((row) => row._id === id);
      if (!transaction) continue;
      toasted.add(id);
      notify(
        transactionName(transaction),
        id,
        formatUnsignedAmount(transaction.amountMinor, transaction.currency),
      );
    }
  });
  $effect(() => {
    if (payee === null) pushedPayee = false;
  });
  function resetInboxScroll(month: string, next: InboxSelection) {
    const key = inboxParams(month, next).toString();
    inboxPositions.delete(key);
    const screen = inboxList ?? monthScreen;
    if (key === inboxParams(live.month, selection).toString() && screen) screen.scrollTop = 0;
  }
  const toDays = () =>
    requestAnimationFrame(() =>
      document
        .getElementById("nota-days")
        ?.scrollIntoView({ block: "start", behavior: reduce.current ? "instant" : "smooth" }),
    );
  function monthHref(next: string) {
    return wide
      ? tabHref("month", next, base)
      : phoneHref("inbox", next, { ...selection, page: 1 }, base);
  }
  function showMonth(next: string, nextGroup?: GroupId | null) {
    if (!wide) {
      const changed = {
        page: 1,
        group: nextGroup === undefined ? selection.group : nextGroup,
        query: nextGroup === undefined ? selection.query : "",
      };
      resetInboxScroll(next, changed);
      go(phoneHref("inbox", next, changed, base));
      return;
    }
    if (next !== live.month || tab !== "month" || payee !== null) go(tabHref("month", next, base));
    filtered = nextGroup === undefined ? undefined : { month: next, group: nextGroup };
    if (nextGroup !== undefined) toDays();
    else monthScreen?.scrollTo({ top: 0 });
  }
  function selectMonth(next: string) {
    resetInboxScroll(next, { ...selection, page: 1 });
    go(phoneHref(phoneTab, next, { ...selection, page: 1 }, base));
  }
  function changeInbox(change: InboxChange) {
    const next = { ...selection };
    switch (change.kind) {
      case "page":
      case "clamp-page":
        next.page = change.page;
        break;
      case "group":
        next.group = change.group;
        next.page = 1;
        break;
      case "query":
        next.query = change.query;
        next.page = 1;
        break;
    }
    resetInboxScroll(live.month, next);
    go(
      phoneHref("inbox", live.month, next, base),
      change.kind === "query" || change.kind === "clamp-page",
    );
  }
  function showTab(next: Tab) {
    if (next === tab && payee === null) {
      if (next === "month")
        (wide ? monthScreen : inboxList)?.scrollTo({
          top: 0,
          behavior: reduce.current ? "instant" : "smooth",
        });
      return;
    }
    go(
      wide
        ? tabHref(next, live.month, base)
        : phoneHref(
            next === "month" ? "inbox" : next === "emails" ? "settings" : next,
            live.month,
            selection,
            base,
          ),
    );
  }
  function payeeHref(name: string) {
    const next = wide
      ? new URLSearchParams({ month: live.month })
      : inboxParams(live.month, selection);
    if (!wide && tab === "month" && phoneTab !== "inbox") next.set("section", phoneTab);
    next.set("name", name);
    return `${base}/payee?${next}`;
  }
  function openPayee(name: string) {
    const href = payeeHref(name);
    if (payee !== null) {
      go(href, true);
      return;
    }
    pushedPayee = true;
    go(href);
  }
  function closePayee() {
    if (pushedPayee) window.history.back();
    else
      go(
        wide ? tabHref(tab, live.month, base) : phoneHref("inbox", live.month, selection, base),
        true,
      );
  }
  function showTransaction(id: string) {
    if (!wide) {
      const next = inboxPageForTransaction({ transactions: live.data?.transactions ?? [], id });
      if (next === null) return;
      go(phoneHref("inbox", live.month, { page: next, group: undefined, query: "" }, base));
    } else {
      if (tab !== "month" || payee !== null) go(tabHref("month", live.month, base));
      filtered = undefined;
    }
    targetTransaction = id;
  }
  $effect(() => {
    if (!targetTransaction || payee !== null) return;
    void routePath;
    void selection;
    void phoneTab;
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
  const projectedLive = untrack(
    () =>
      new Proxy(live, {
        get(_target, key) {
          if (key === "data")
            return live.data && historyPending
              ? projectMonth(
                  live.data,
                  pendingGroups,
                  live.month,
                  live.today,
                  live.preferences?.bigThresholdMinor ?? defaultPreferences.bigThresholdMinor,
                )
              : live.data;
          return Reflect.get(live, key);
        },
      }),
  );
  const nota: Nota = {
    live: projectedLive,
    get pendingGroups() {
      return pendingGroups;
    },
    get historyPending() {
      return historyPending;
    },
    get wide() {
      return wide;
    },
    get tab() {
      return tab;
    },
    get view() {
      return preference.current;
    },
    setView: preference.set,
    get filter() {
      return filter;
    },
    showGroup(group) {
      if (!wide) {
        const next = { page: 1, group, query: group === undefined ? selection.query : "" };
        resetInboxScroll(live.month, next);
        go(phoneHref("inbox", live.month, next, base));
        return;
      }
      filtered = group === undefined ? undefined : { month: live.month, group };
      if (group !== undefined) toDays();
    },
    showMonth,
    selectMonth,
    monthHref,
    showTab,
    openPayee,
    payeeHref,
    chooseGroups(payees, options = {}) {
      sheetOptions = options;
      saves.dispatch({ type: "open", payees, remove: options.remove ?? false });
    },
    saveGroup: (payee, group) => saves.save(payee, group, false),
    endPayment: saves.end,
    ending: (payment) => saves.pending.some((save) => sameEnd(save, payment)),
  };
  setNota(nota);
  const counterpartyOf = (name: string) =>
    saves.sheet.payees.find((payee) => payee.name === name)?.counterparty ??
    saves.sheet.errors.find((error) => error.name === name)?.counterparty ??
    name;
  const drawerEase = cubicBezier(0.32, 0.72, 0, 1);
  function pushScreen(_node: HTMLElement) {
    return {
      duration: reduce.current ? 0 : 280,
      easing: drawerEase,
      css: (t: number) =>
        reduce.current ? `opacity: ${t}` : `transform: translateX(${(1 - t) * 100}%)`,
    };
  }
  function swipeStart(event: PointerEvent) {
    if (event.button === 0) start = { x: event.clientX, y: event.clientY, time: event.timeStamp };
  }
  function swipeMove(event: PointerEvent) {
    if (start && Math.abs(event.clientX - start.x) > Math.abs(event.clientY - start.y))
      drag = Math.max(0, event.clientX - start.x);
  }
  function swipeEnd(event: PointerEvent) {
    if (!start) return;
    if (drag > 100 || drag / Math.max(1, event.timeStamp - start.time) > 0.5) closePayee();
    start = null;
    drag = 0;
  }
</script>

{#snippet brand()}
  <span class={styles.brand} role="img" aria-label="Fud"
    ><span class={styles.brandText} aria-hidden="true">fud</span><img
      src="/mascot-hug-v1.png"
      alt=""
      width="68"
      height="74"
      loading="eager"
      class={styles.brandMascot}
    /></span
  >
{/snippet}
{#snippet controls(back = false, onBack: (() => void) | undefined = undefined)}
  {#if !wide}
    <header class={styles.phoneHeader}>
      {#if back || onBack}<button
          class={styles.iconButton}
          aria-label="Kembali"
          onclick={onBack ?? (() => window.history.back())}><Icon name="ChevronLeft" /></button
        >{/if}
      {@render brand()}
      <div class={styles.phoneActions}>
        {#if live.demo}<a class={styles.chip} href={resolve("/sign-in")}>Masuk</a>{:else}<button
            class={styles.iconButton}
            aria-label={live.refreshing ? "Memuat…" : "Muat ulang"}
            disabled={live.refreshing}
            onclick={() => void live.refresh?.()}><Icon name="RepeatIcon" /></button
          >{/if}
        <a
          href={resolve(phoneHref("settings", live.month, selection, base))}
          class={styles.iconButton}
          aria-label="Pengaturan"
          onclick={inPlace(() => go(phoneHref("settings", live.month, selection, base)))}
          ><Icon name="SettingsIcon" /></a
        >
      </div>
      {#if live.refreshError}<span class={styles.headerError} role="alert"
          >Catatan belum dapat dimuat. Pilih Muat ulang.</span
        >{/if}
    </header>
  {:else}
    <div class={styles.recordControls}>
      <div class={styles.recordActions}>
        {#if live.demo}<span>Demo · data contoh</span><button
            class={styles.chip}
            onclick={live.demo.reset}>Atur ulang demo</button
          ><a class={styles.chip} href={resolve("/sign-in")}>Masuk</a>
        {:else}<button
            class={styles.chip}
            disabled={live.refreshing}
            onclick={() => void live.refresh?.()}
            >{live.refreshing ? "Memuat…" : "Muat ulang"}</button
          >{#if live.refreshError}<span role="alert"
              >Catatan belum dapat dimuat. Pilih Muat ulang.</span
            >{/if}{/if}
      </div>
    </div>
  {/if}
{/snippet}
{#snippet monthStatus()}<p class={styles.lead} role={live.data === null ? undefined : "status"}>
    {live.data === null ? "Catatan belum dapat dimuat. Coba muat ulang." : "Memuat bulan ini…"}
  </p>{/snippet}
{#snippet trendsFeedback()}
  <div style="position: relative" aria-busy={historyPending}>
    {#if historyPending}<p class={styles.lead} role="status" style="position: absolute; inset: 0">
        Memperbarui tren…
      </p>{/if}
    <div inert={historyPending} style:visibility={historyPending ? "hidden" : undefined}>
      <Trends />
    </div>
  </div>
{/snippet}
{#snippet panel()}
  {#if payee !== null}
    <div class={styles.line} style="align-items: center; margin: -8px 0 8px -4px">
      <button class={styles.iconButton} aria-label="Tutup penerima" onclick={closePayee}
        ><Icon name="CloseIcon" /></button
      ><span class={styles.rowSub}>Penerima</span>
    </div>
    {#key payee}<PayeeView name={payee} />{/key}
  {:else}<PaceSlip /><WhereSlip /><DecisionSlip /><RepeatingSlip /><BigSlip />{/if}
{/snippet}
<div class={`${styles.theme} ${styles.root}`}>
  {#if onboarding}
    <main class={styles.onboarding}>
      {#if wide}<p class={styles.wordmark}>fud</p>{:else}{@render brand()}{/if}<Settings
        onboarding
        onDone={() => {
          requiredOnboarding = false;
          go(tabHref("month", live.month, base), true);
        }}
      />
    </main>
  {:else if wide}
    <div
      class={styles.wide}
      data-single={payee === null && (tab !== "month" || !live.data) ? "" : undefined}
    >
      <nav class={styles.rail} aria-label="Navigasi Fud">
        {@render brand()}
        {#each tabs as item (item.id)}<a
            href={resolve(tabHref(item.id, live.month, base))}
            class={styles.railItem}
            aria-current={tab === item.id ? "page" : undefined}
            onclick={inPlace(() => showTab(item.id))}
            ><Icon
              name={item.icon}
            />{item.label}{#if item.id === "month" && live.unseen.size > 0}<span
                class={styles.badge}
                role="img"
                aria-label="Transaksi baru"
              ></span>{/if}</a
          >{/each}
        <div class={styles.railFoot}>
          {#if !live.demo}<div class={styles.signOut}>
              <a
                class={styles.chip}
                href={resolve("/sign-out")}
                onclick={signOut}
                onauxclick={signOut}>Keluar</a
              >
            </div>{/if}
        </div>
      </nav>
      <main bind:this={monthScreen} class={styles.column}>
        {@render controls()}
        {#if tab === "month"}<MonthBar />{#if live.data}{#key live.month}<div class={styles.reveal}>
                <TotalSlip /><Answer />
              </div>{/key}<Days />{:else}{@render monthStatus()}{/if}{/if}
        {#if tab === "trends"}{@render trendsFeedback()}{/if}
        {#if tab === "emails"}<Emails />{/if}
        {#if tab === "settings"}<Settings
            onStart={() => go(`${tabHref("settings", live.month, base)}&setup=1`)}
          />{/if}
      </main>
      {#if payee !== null || (tab === "month" && live.data)}<aside
          class={styles.panel}
          aria-label={payee !== null ? "Penerima" : "Bulan ini"}
        >
          {@render panel()}
        </aside>{/if}
    </div>
  {:else}
    <div class={styles.stage}>
      <div class={styles.base} data-pushed={payee !== null ? "" : undefined} inert={payee !== null}>
        {#if phoneTab === "inbox"}
          <main class={styles.inboxScreen}>
            {@render controls()}
            <h1 class={styles.srOnly}>Inbox</h1>
            <Inbox
              {selection}
              onChange={changeInbox}
              bind:listRef={inboxList}
              positions={inboxPositions}
            />
          </main>
        {:else}
          <main class={styles.screen} data-feature={phoneTab}>
            {@render controls(phoneTab === "settings")}
            {#if phoneTab === "trends"}{@render trendsFeedback()}
            {:else if phoneTab === "settings"}<Settings
                onStart={() => go(`${phoneHref("settings", live.month, selection, base)}&setup=1`)}
              />
            {:else}<h1 class={styles.srOnly}>
                {phoneTabs.find((item) => item.id === phoneTab)?.label}
              </h1>
              <MonthSelect />
              {#if live.data}{#if phoneTab === "daily"}<TotalSlip /><Answer /><PaceSlip /><BigSlip
                  />{/if}{#if phoneTab === "categories"}<WhereSlip /><DecisionSlip
                  />{/if}{#if phoneTab === "repeating"}<RepeatingSlip
                  />{/if}{:else}{@render monthStatus()}{/if}
            {/if}
          </main>
        {/if}
        <nav class={styles.tabbar} aria-label="Navigasi Fud">
          {#each phoneTabs as item (item.id)}<a
              href={resolve(phoneHref(item.id, live.month, selection, base))}
              class={styles.tab}
              aria-current={phoneTab === item.id ? "page" : undefined}
              onclick={inPlace(() => go(phoneHref(item.id, live.month, selection, base)))}
              ><Icon
                name={item.icon}
              />{item.label}{#if item.id === "inbox" && live.unseen.size > 0}<span
                  class={styles.badge}
                  role="img"
                  aria-label="Transaksi baru"
                ></span>{/if}</a
            >{/each}
        </nav>
      </div>
      {#if payee !== null}<div
          class={styles.pushed}
          role="region"
          aria-label="Penerima"
          style:transform={drag ? `translateX(${drag}px)` : undefined}
          style:transition={start || reduce.current
            ? "none"
            : "transform 280ms cubic-bezier(.32, .72, 0, 1)"}
          style="touch-action: pan-y"
          transition:pushScreen
          onpointerdown={swipeStart}
          onpointermove={swipeMove}
          onpointerup={swipeEnd}
          onpointercancel={() => {
            start = null;
            drag = 0;
          }}
        >
          <main class={styles.screen}>
            {@render controls(false, closePayee)}{#key payee}<PayeeView name={payee} />{/key}
          </main>
        </div>{/if}
    </div>
  {/if}
  <div class={styles.notices}>
    {#if !saves.sheet.open}<SaveErrors
        errors={saves.sheet.errors}
        onRetry={(error: GroupSave) => saves.save(error, error.group, false)}
      />{/if}<SaveErrors
      errors={saves.errors}
      onRetry={saves.end}
      action="mengakhiri pembayaran rutin ke"
    />
  </div>
  <GroupSheet
    sheet={saves.sheet}
    suggestions={sheetOptions.suggestions ?? []}
    period={sheetOptions.period ?? "bulan ini"}
    onClose={() => saves.dispatch({ type: "close" })}
    onSave={(name, group, advance) =>
      saves.save({ name, counterparty: counterpartyOf(name) }, group, advance)}
  />
  <div class={styles.toastStack} role="region" aria-label="Notifikasi" aria-relevant="additions">
    {#each messages as message (message.id)}<div class={styles.toast} role="status">
        <span class={styles.mark} aria-hidden="true"></span><span class={styles.toastText}
          >{message.message}</span
        >{#if message.transaction}<button
            class={styles.button}
            data-quiet=""
            style="min-height: 36px"
            onclick={() => {
              dismiss(message.id);
              if (message.transaction) showTransaction(message.transaction);
            }}>Lihat</button
          >{/if}
      </div>{/each}
  </div>
</div>
