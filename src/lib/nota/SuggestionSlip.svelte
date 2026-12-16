<script lang="ts">
  import { css } from "./style";

  import { netAmount } from "../../../app/money";
  import { displayName, payeesFor } from "../../../app/month";
  import { cx, getNota, groupLabel } from "./context";

  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";
  import styles from "../../../app/nota/nota.module.css";

  const nota = getNota();
  let { openPayee, saveGroup } = $derived(nota);
  // `nota.data` already drops Payees with a save in flight, so a tapped row leaves at once.
  // payeesFor lists the largest IDR Spent first, and takes each counterparty from the latest payment.
  let rows = $derived.by(() => {
    const data = nota.data;
    if (!data) return [];
    const groups = new Map(data.suggestions.map(({ name, group }) => [name, group]));
    return payeesFor(data.transactions).flatMap((payee) => {
      const group = groups.get(payee.name);
      return group ? [{ ...payee, group }] : [];
    });
  });
</script>

{#if rows.length}
  <Slip>
    <SlipHead title="Saran grup" meta="{rows.length} penerima" />
    {#each rows as { name, counterparty, amountMinor, group } (name)}
      {@const label = displayName(counterparty) || "Tanpa nama"}
      <div class={cx(styles.line, styles.repeatingRow)} style={css({ alignItems: "center" })}>
        <button
          class={styles.row}
          style={css({ flex: 1, width: "auto" })}
          onclick={() => openPayee(name)}
        >
          <span class={styles.rowText}>
            <span class={styles.name}>{label}</span>
            <span class={styles.rowSub}>{netAmount(amountMinor)}</span>
          </span>
        </button>
        <button
          class="offer"
          aria-label="Jadikan {groupLabel(group)} untuk {label}"
          onclick={() => saveGroup({ name, counterparty }, group)}
        >
          Jadikan {groupLabel(group)}
        </button>
      </div>
    {/each}
  </Slip>
{/if}

<style>
  .offer {
    min-height: 44px;
    padding: 0 18px;
    border-radius: 22px;
    background: var(--yellow);
    color: var(--on-yellow);
    font: inherit;
    font-size: 14px;
    font-weight: 650;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    transition: transform 140ms var(--ease-out);
  }
  .offer:active {
    transform: scale(0.97);
  }
</style>
