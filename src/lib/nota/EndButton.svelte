<script lang="ts">
  import type { RepeatingPayment } from "../../../domain/spendingRules";

  import { displayName } from "../../../app/month";
  import { getNota } from "./context";

  import styles from "../../../app/nota/nota.module.css";

  let { payment }: { payment: RepeatingPayment } = $props();
  const nota = getNota();
  let { endPayment } = $derived(nota);
  let armed = $state(false);
  $effect(() => {
    if (!armed) return;
    const timer = setTimeout(() => (armed = false), 3000);
    return () => clearTimeout(timer);
  });
  let name = $derived(displayName(payment.counterparty) || "Tanpa nama");
</script>

<button
  class={styles.button}
  data-quiet={armed ? undefined : ""}
  data-danger={armed ? "" : undefined}
  aria-label={armed
    ? `Konfirmasi: akhiri pembayaran rutin ke ${name} dalam ${payment.currency}`
    : `Akhiri pembayaran rutin ke ${name} dalam ${payment.currency}`}
  onclick={() => {
    // A second tap confirms, so a stray tap on a list row ends nothing.
    if (!armed) return (armed = true);
    armed = false;
    endPayment(payment);
  }}
>
  {armed ? "Ketuk untuk akhiri" : "Akhiri"}
</button>
