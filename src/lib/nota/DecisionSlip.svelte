<script lang="ts">
  import { netAmount } from "../../../app/money";
  import { displayName, payeeKey, payeesFor } from "../../../app/month";
  import { cx, groupLabel, getNota } from "./context";

  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";
  import styles from "../../../app/nota/nota.module.css";

  const inline = 3;
  const nota = getNota();
  let { live, chooseGroups, saveGroup, openPayee } = $derived(nota);
  let data = $derived(nota.live.data!);
  let ungrouped = $derived(payeesFor(data.transactions).filter(({ group }) => group === null));
  let suggestions = $derived(
    data.suggestions.filter(
      ({ group }) => !live.preferences || live.preferences.groups.includes(group),
    ),
  );
</script>

{#if ungrouped.length > 0}
  <Slip>
    <div class={styles.groupIntro}>
      <SlipHead title="Perlu kategori" meta={ungrouped.length} />
      <img src="/mascot-sorting-v1.png" alt="" width={96} height={104} class={styles.groupMascot} />
    </div>

    {#each ungrouped.slice(0, inline) as payee (payee.name)}
      {@const suggestion = suggestions.find(({ name }) => name === payee.name)?.group}
      {@const count = data.transactions.filter(
        ({ counterparty }) => payeeKey(counterparty) === payee.name,
      ).length}

      <div class={styles.decision}>
        <button class={styles.row} onclick={() => openPayee(payee.name)}>
          <span class={styles.rowText}>
            <span class={styles.line}>
              <span class={styles.name}>
                {displayName(payee.counterparty) || "Tanpa nama"}
              </span>
              <span class={styles.leader}></span>
              <span class={cx(styles.num, styles.amount)}>
                {payee.amountMinor === 0 && payee.otherAmounts.length > 0
                  ? netAmount(payee.otherAmounts[0].amountMinor, payee.otherAmounts[0].currency)
                  : netAmount(payee.amountMinor)}
              </span>
            </span>
            <span class={styles.rowSub}>
              {count} pembayaran
              {suggestion ? ` · saran: ${groupLabel(suggestion)}` : ""}
            </span>
          </span>
        </button>
        <div class={styles.decisionActions}>
          {#if suggestion}
            <button class={styles.button} onclick={() => saveGroup(payee, suggestion)}>
              Pilih {groupLabel(suggestion)}
            </button>
          {/if}

          <button
            class={styles.button}
            data-quiet=""
            onclick={() => chooseGroups([payee], { suggestions })}
          >
            {suggestion ? "Kategori lain" : "Pilih kategori"}
          </button>
        </div>
      </div>
    {/each}

    {#if ungrouped.length > 1}
      <button
        class={cx(styles.chip, styles.reviewAll)}
        onclick={() => chooseGroups(ungrouped, { suggestions })}
      >
        Periksa semua ({ungrouped.length})
      </button>
    {/if}
  </Slip>
{/if}
