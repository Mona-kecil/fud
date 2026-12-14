<script lang="ts">
  import { displayName, payeeKey } from "../../../app/month";
  import { netAmount } from "../../../app/money";
  import { needsTransferCheck } from "../../../domain/spendingRules";
  import { getNota } from "./context";
  import UndoCorrection from "./UndoCorrection.svelte";
  import styles from "../../../app/nota/nota.module.css";

  const nota = getNota();
  const transfer = $derived(
    nota.live.home
      ? nota.live.home.transfer
      : nota.data?.transactions.find((row) => needsTransferCheck(row, nota.data?.rules)),
  );
</script>

{#if nota.undo.receipt?.transfer}
  <UndoCorrection />
{:else if transfer && !nota.historyPending}
  {@const name = payeeKey(transfer.counterparty)}
  {@const payee = { name, counterparty: transfer.counterparty }}
  <section aria-labelledby="transfer-question">
    <h2 id="transfer-question">
      Transfer {netAmount(transfer.amountMinor)} ke {displayName(transfer.counterparty)} itu ke rekeningmu?
    </h2>
    <p>
      Kalau milikmu, Fud tidak menghitung transaksi lama dan baru dengan nama ini sebagai
      pengeluaran.
    </p>
    <button class={styles.chip} onclick={() => nota.saveGroup(payee, "own", true)}
      >Rekening sendiri</button
    >
    <button class={styles.chip} onclick={() => nota.saveGroup(payee, "people", true)}
      >Orang lain</button
    >
  </section>
{/if}

<style>
  section {
    margin-block: 18px;
    padding: 16px 18px;
    background: var(--press);
    border-radius: 18px;
    overflow-wrap: anywhere;
    line-height: 1.5;
  }
  h2 {
    font-size: 16px;
    font-weight: 670;
  }
  p {
    font-size: 14px;
    color: var(--ink-2);
    margin-block: 4px 10px;
  }
  button {
    margin: 4px 4px 0 0;
    min-height: 44px;
  }
</style>
