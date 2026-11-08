<script lang="ts">
  import { untrack } from "svelte";
  import { css } from "./style";
  import { formatUnsignedAmount, netAmount } from "../../../app/money";
  import { dayLabel, monthLabel, type TrendsData } from "../../../app/month";
  import { cx, getNota } from "./context";
  import Rolling from "./Rolling.svelte";
  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";

  import styles from "../../../app/nota/nota.module.css";

  let { trends, usual }: { trends: TrendsData; usual: number | null } = $props();
  const nota = getNota();
  let { showMonth } = $derived(nota);
  let { months } = $derived(trends);
  let picked = $state(untrack(() => months.length - 1));
  let chosen = $derived(months[Math.min(picked, months.length - 1)]);
  let top = $derived(Math.max(1, usual ?? 0, ...months.map(({ spentMinor }) => spentMinor)));
</script>

{#if chosen}
  <Slip>
    <SlipHead title="Pengeluaran tiap bulan" />
    <div class={styles.monthBars} role="group" aria-label="Bulan" data-noswipe="">
      {#if usual !== null}
        <span
          class={styles.usualLine}
          style={css({ bottom: `calc(24px + (100% - 24px) * ${usual / top})` })}
        >
          <span>biasanya</span>
        </span>
      {/if}

      {#each months as month, index (month.month)}
        <button
          class={cx(styles.barCol, index === picked && styles.barPicked)}
          aria-pressed={index === picked}
          aria-label={`${monthLabel(month.month)}${month.partial ? " sejauh ini" : ""}: ${netAmount(month.spentMinor)}`}
          onclick={() => (picked = index)}
        >
          <span class={styles.stackTrack}>
            <span
              class={cx(styles.stackBar, month.partial && styles.barPartial)}
              style={css({ height: `${(Math.max(0, month.spentMinor) / top) * 100}%` })}
            >
              <span class={styles.stackTop} style={css({ flexGrow: Math.max(0, month.bigMinor) })}
              ></span>
              <span
                class={styles.stackBottom}
                style={css({ flexGrow: Math.max(0, month.everydayMinor) })}
              ></span>
            </span>
          </span>
          <span class={styles.barLabel}>{monthLabel(month.month, false).slice(0, 3)}</span>
        </button>
      {/each}
    </div>
    <div class={styles.barReadout} aria-live="polite">
      <div class={styles.line}>
        <span class={styles.name}>
          {monthLabel(chosen.month)}
          {chosen.partial ? ` sampai ${dayLabel(trends.today, false)}` : ""}
        </span>
        <span class={styles.leader}></span>
        <Rolling value={chosen.spentMinor} className={styles.amount} />
      </div>
      <p class={styles.paceKeys}>
        <span>
          <span class={styles.keyBlock} aria-hidden="true"></span>
          Harian <b class={styles.num}>{netAmount(chosen.everydayMinor)}</b>
        </span>
        <span>
          <span class={cx(styles.keyBlock, styles.keyHatch)} aria-hidden="true"></span>
          Besar <b class={styles.num}>{netAmount(chosen.bigMinor)}</b>
        </span>
      </p>
      <div class={styles.line} style={css({ alignItems: "center", marginTop: 2 })}>
        <span class={styles.rowSub}>
          {#if usual === null}
            {"Belum ada pembanding bulanan"}
          {:else}
            <span class={styles.keyDash} aria-hidden="true"></span>
            Biasanya sebulan <span class={styles.num}>{formatUnsignedAmount(usual)}</span>
          {/if}
        </span>
        <span class={styles.leader} style={css({ visibility: "hidden" })}></span>
        <button class={styles.chip} onclick={() => showMonth(chosen.month)}>
          Buka {monthLabel(chosen.month, false)}
        </button>
      </div>
    </div>
  </Slip>
{/if}
