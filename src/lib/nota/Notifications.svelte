<script lang="ts">
  import { onDestroy } from "svelte";
  import { formatUnsignedAmount } from "../../../app/money";
  import { transactionName } from "../../../app/month";
  import { getNota } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  let { showTransaction }: { showTransaction: (id: string) => void } = $props();
  const nota = getNota();
  const announced = new Set<string>();
  let message = $state<{ text: string; transaction: string; month: string }>();
  let timer: ReturnType<typeof setTimeout>;

  function notify(text: string, transaction: string) {
    clearTimeout(timer);
    message = { text, transaction, month: nota.live.month };
    timer = setTimeout(() => {
      message = undefined;
    }, 5000);
  }
  onDestroy(() => clearTimeout(timer));

  $effect(() => {
    const unseen = nota.live.unseen;
    if (!unseen.size) return;
    const fresh = (nota.live.home ?? nota.data)?.transactions.filter(
      ({ _id }) => unseen.has(_id) && !announced.has(_id),
    );
    if (!fresh?.length) return;
    for (const row of fresh) announced.add(row._id);
    const first = fresh[0];
    const amount = formatUnsignedAmount(first.amountMinor, first.currency);
    notify(
      fresh.length === 1
        ? `${transactionName(first)} · ${first.direction === "credit" ? "+" : ""}${amount}`
        : `${fresh.length} transaksi baru`,
      first._id,
    );
  });
</script>

<div class={styles.toastStack} role="region" aria-label="Notifikasi" aria-relevant="additions text">
  {#if message && message.month === nota.live.month}
    {@const transaction = message.transaction}
    <div class={styles.toast} role="status">
      <span class={styles.mark} aria-hidden="true"></span>
      <span class={styles.toastText}>{message.text}</span>
      <button
        class={styles.button}
        data-quiet=""
        onclick={() => {
          showTransaction(transaction);
          message = undefined;
        }}>Lihat</button
      >
    </div>
  {/if}
</div>
