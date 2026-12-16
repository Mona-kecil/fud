<script lang="ts">
  import { resolve } from "$app/paths";
  import { categoryLabel, getNota } from "./context";
  import { go, inPlace, screenHref } from "./navigation";
  import { displayName, payeesFor } from "../../../app/month";
  import { countsInSpent } from "../../../domain/spendingRules";
  import { netAmount } from "../../../app/money";
  import MonthSelect from "./MonthSelect.svelte";
  import TotalSlip from "./TotalSlip.svelte";
  import PaceSlip from "./PaceSlip.svelte";
  import RepeatingSlip from "./RepeatingSlip.svelte";
  import SuggestionSlip from "./SuggestionSlip.svelte";
  import Trends from "./Trends.svelte";
  import GroupIcon from "./GroupIcon.svelte";
  import Icon from "./Icon.svelte";
  import styles from "../../../app/nota/nota.module.css";
  const nota = getNota();
  let { screen }: { screen: "reports" | "repeating" | "trends" } = $props();
  const data = $derived(nota.data);
  const merchants = $derived(payeesFor((data?.transactions ?? []).filter(countsInSpent)));
  const categories = $derived(
    [...(data?.groups ?? [])]
      .filter(({ group }) => group !== "own")
      .sort((a, b) => b.amountMinor - a.amountMinor),
  );
  const largest = $derived(Math.max(1, ...categories.map(({ amountMinor }) => amountMinor)));
  let opened = $state<string[]>([]);
  const toggle = (key: string) =>
    (opened = opened.includes(key) ? opened.filter((open) => open !== key) : [...opened, key]);
  const full = $derived(
    screenHref("inbox", nota.live.month, { page: 1, group: undefined, query: "" }),
  );
</script>

{#if screen === "trends"}
  <h1 class={styles.screenTitle}>Tren</h1>
  {#if nota.historyPending}<p role="status">Memperbarui tren…</p>{:else}<Trends />{/if}
{:else}
  <h1 class={styles.srOnly}>Ringkasan</h1>
  <header><MonthSelect /></header>
  {#if !data}
    <p class={styles.lead} role="status">
      {data === null ? "Catatan belum dapat dimuat. Coba muat ulang." : "Memuat bulan ini…"}
    </p>
  {:else if screen === "repeating"}
    <RepeatingSlip />
  {:else}
    <TotalSlip />
    <PaceSlip />
    <SuggestionSlip />
    {#if categories.length}
      <h2 class={styles.slipTitle}>Ke mana uangmu?</h2>
      <ul class="categories">
        {#each categories as { group, amountMinor } (group ?? "none")}
          {@const key = group ?? "none"}
          {@const payees = merchants.filter((merchant) => merchant.group === group)}
          <li>
            <button
              class="category"
              aria-expanded={opened.includes(key)}
              aria-controls={`payees-${key}`}
              onclick={() => toggle(key)}
            >
              <GroupIcon {group} />
              <span class="name">{categoryLabel(group)}</span>
              <b class={styles.num}>{netAmount(amountMinor)}</b>
              <span class="bar" aria-hidden="true">
                <i
                  style:width="{(Math.max(0, amountMinor) / largest) * 100}%"
                  style:background="var(--g-{key})"
                ></i>
              </span>
            </button>
            {#if opened.includes(key)}
              <ul id={`payees-${key}`} class="payees">
                {#each payees as merchant (merchant.name)}
                  <li>
                    <a
                      href={resolve(nota.payeeHref(merchant.name))}
                      onclick={inPlace(() => nota.openPayee(merchant.name))}
                      ><span class={styles.name}
                        >{displayName(merchant.counterparty) || "Tanpa nama"}</span
                      ><b class={styles.num}>{netAmount(merchant.amountMinor)}</b></a
                    >
                  </li>
                {/each}
              </ul>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    <nav>
      {#each [{ href: full, label: "Riwayat lengkap" }, { href: nota.href("repeating"), label: "Pembayaran rutin" }, { href: nota.href("trends"), label: "Tren bulanan" }] as link (link.label)}
        <a href={resolve(link.href)} onclick={inPlace(() => go(link.href))}
          >{link.label} <Icon name="ChevronRight" /></a
        >
      {/each}
    </nav>
  {/if}
{/if}

<style>
  header :global(select) {
    font-size: 24px;
    font-weight: 750;
    letter-spacing: -0.03em;
  }
  h2 {
    margin-block: 12px;
  }
  .categories,
  .payees {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .categories {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    column-gap: 10px;
  }
  .categories > li {
    display: grid;
    grid-template-columns: subgrid;
    grid-column: 1 / -1;
  }
  .category {
    display: grid;
    grid-template-columns: subgrid;
    grid-column: 1 / -1;
    grid-template-areas:
      "icon name amount"
      "icon bar amount";
    align-items: center;
    row-gap: 6px;
    min-height: 56px;
    padding-block: 8px;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    border-radius: 12px;
    transition: background-color 120ms ease;
  }
  .category:active {
    background: var(--press);
  }
  .category :global(svg) {
    grid-area: icon;
    margin-inline: 2px 0;
  }
  .name {
    grid-area: name;
    min-width: 0;
    font-size: 15px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  .category b {
    grid-area: amount;
    text-align: right;
  }
  .bar {
    grid-area: bar;
    height: 6px;
    border-radius: 3px;
    background: var(--press);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    min-width: 3px;
    border-radius: 3px;
  }
  .payees {
    grid-column: 1 / -1;
    margin: 0 0 8px 38px;
  }
  .payees a {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 44px;
    font-size: 14px;
  }
  .payees b {
    font-size: 14px;
  }
  b {
    font-size: 15px;
    font-weight: 650;
    flex-shrink: 0;
  }
  nav {
    margin-top: 22px;
  }
  nav a {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-height: 56px;
    font-size: 16px;
    font-weight: 650;
  }
  nav :global(svg) {
    width: 18px;
    color: var(--ink-2);
  }
</style>
