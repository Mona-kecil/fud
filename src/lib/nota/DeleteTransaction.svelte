<script lang="ts">
  import { tick } from "svelte";
  import { formatUnsignedAmount } from "../../../app/money";
  import { transactionName } from "../../../app/month";
  import { getNota, type PayeeData } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  let { transaction }: { transaction: PayeeData["transactions"][number] } = $props();
  const nota = getNota();
  let asking = $state(false);
  let trigger = $state<HTMLButtonElement>();
  const pending = $derived(nota.deleting(transaction._id));
  const name = $derived(transactionName(transaction));
  const amount = $derived(
    (transaction.direction === "credit" ? "+" : "") +
      formatUnsignedAmount(transaction.amountMinor, transaction.currency),
  );

  function focusCancel(node: HTMLButtonElement) {
    node.focus({ preventScroll: true });
  }
  async function cancel() {
    asking = false;
    await tick();
    trigger?.focus({ preventScroll: true });
  }
  // Escape ends the question and must not also close the panel behind it.
  function escape(event: KeyboardEvent) {
    if (event.key !== "Escape" || pending) return;
    event.preventDefault();
    void cancel();
  }
  function remove() {
    nota.deleteTransaction({ id: transaction._id, counterparty: transaction.counterparty });
  }
</script>

{#if asking}
  <div class="confirm" role="group" aria-labelledby="delete-transaction">
    <p id="delete-transaction"><strong>Hapus transaksi ini?</strong></p>
    <p>{name} · {amount}</p>
    <p>Tidak bisa dibatalkan.</p>
    <div class="actions">
      <button
        class={styles.button}
        data-danger
        disabled={pending}
        onclick={remove}
        onkeydown={escape}
      >
        {pending ? "Menghapus…" : "Hapus"}
      </button>
      <button
        class={styles.button}
        data-quiet
        disabled={pending}
        onclick={cancel}
        onkeydown={escape}
        use:focusCancel
      >
        Batal
      </button>
    </div>
  </div>
{:else}
  <button
    bind:this={trigger}
    class="{styles.button} trigger"
    data-quiet
    aria-label={`Hapus transaksi ${name} ${amount}`}
    onclick={() => (asking = true)}
  >
    Hapus
  </button>
{/if}

<style>
  .trigger[data-quiet] {
    margin: 0 0 14px;
    color: var(--red);
  }
  .confirm {
    margin: 0 0 14px;
    padding: 16px;
    border-radius: 16px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--rule);
  }
  p {
    margin: 0 0 6px;
    font-size: 15px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 12px;
  }
</style>
