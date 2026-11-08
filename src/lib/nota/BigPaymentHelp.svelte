<script lang="ts">
  import { formatUnsignedAmount } from "../../../app/money";

  import styles from "../../../app/nota/nota.module.css";

  let { threshold }: { threshold: number } = $props();
  const id = $props.id();
</script>

<details
  class={styles.bigPaymentHelp}
  onfocusout={(event) => {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
      event.currentTarget.open = false;
  }}
>
  <summary
    aria-label="Tentang pembayaran besar"
    aria-describedby={id}
    onkeydown={(event) => {
      if (event.key === "Escape") {
        const details = event.currentTarget.closest("details");
        if (details) details.open = false;
      }
    }}
  >
    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" stroke-width="1.5" />
      <path d="M10 9v5" stroke="currentColor" stroke-width="1.5" />
      <circle cx="10" cy="6" r="1" fill="currentColor" />
    </svg>
  </summary>
  <p {id} role="tooltip">
    Transaksi IDR mulai {formatUnsignedAmount(threshold)} masuk pembayaran besar, terlepas dari kategorinya.
    Pengembalian dana dengan batas yang sama mengurangi total ini. Transfer ke rekening sendiri tidak
    dihitung. Transaksi IDR di bawah batas masuk harian. Ubah batas di Pengaturan.
  </p>
</details>
