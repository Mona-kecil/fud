<script lang="ts">
  import { getNota } from "./context";
  import styles from "../../../app/nota/nota.module.css";
  import { displayName } from "../../../app/month";
  const { undo } = getNota();
</script>

{#if undo.receipt}
  <div class="undo">
    {#if undo.failed}
      <p role="alert">Koreksi belum dibatalkan. Periksa catatan terbaru sebelum mencoba lagi.</p>
    {:else}
      <p role="status">
        {undo.receipt.transfer
          ? displayName(undo.receipt.counterparty) +
            (undo.receipt.group === "own" ? " tidak dihitung." : " tetap dihitung.")
          : "Koreksi tersimpan."}
      </p>
    {/if}
    <button class={styles.chip} disabled={undo.pending} onclick={undo.submit}
      >{undo.pending ? "Membatalkan…" : "Batalkan koreksi"}</button
    >
    {#if undo.receipt.transfer}
      <button class={styles.chip} disabled={undo.pending} onclick={undo.dismiss}>Selesai</button>
    {/if}
  </div>
{/if}

<style>
  .undo {
    display: flex;
    gap: 8px 16px;
    align-items: center;
    flex-wrap: wrap;
    margin-bottom: 16px;
    font-size: 15px;
    overflow-wrap: anywhere;
  }
</style>
