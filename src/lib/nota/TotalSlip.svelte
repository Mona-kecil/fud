<script lang="ts">
  import { netAmount } from "../../../app/money";
  import { getNota } from "./context";
  import Answer from "./Answer.svelte";

  const nota = getNota();
  const live = $derived(nota.live);
  const data = $derived(nota.data!);
  const current = $derived(live.month === live.currentMonth);
  let open = $state(false);
</script>

<section aria-label="Ringkasan pengeluaran" class:past={!current}>
  <div class="total">
    <h2>{current ? "Bulan ini" : "Total pengeluaran"}</h2>
    <strong data-month-total>{netAmount(data.spentMinor)}</strong>
    <button
      aria-label={open ? "Tutup perhitungan" : "Cara Fud menghitung"}
      aria-expanded={open}
      onclick={() => (open = !open)}
    >
      <svg
        viewBox="0 0 24 24"
        width="20"
        height="20"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
  </div>

  {#if open}
    <p class="rule">
      Fud menjumlahkan pembayaran IDR setelah pengembalian dana, di luar transfer ke rekening
      sendiri. Fud membandingkan total hingga tanggal yang sama dengan median dari tiga sampai enam
      bulan sebelumnya yang memiliki transaksi. Pada akhir bulan, Fud membandingkan bulan penuh.
    </p>
  {/if}
  {#if data.usualSpentMinor !== undefined || nota.historyPending}<Answer />{/if}
</section>

<style>
  section {
    margin: 14px 0 20px;
    container-type: inline-size;
    font-variant-numeric: tabular-nums;
  }
  .total {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0 6px;
    min-height: 44px;
    margin-right: -12px;
    font-size: clamp(18px, 5.6cqw, 22px);
    letter-spacing: -0.035em;
  }
  h2 {
    font-weight: 680;
  }
  strong {
    margin-left: auto;
    font-weight: 750;
    overflow-wrap: anywhere;
  }
  .past .total {
    font-size: 18px;
  }
  .past strong {
    order: 1;
    margin: 0;
    width: 100%;
    font-size: min(44px, 9cqw);
    letter-spacing: -0.04em;
  }
  .past button {
    margin-left: auto;
  }
  button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-left: -6px;
    border-radius: 50%;
    cursor: pointer;
    touch-action: manipulation;
    color: var(--ink-2);
  }
  button[aria-expanded="true"] svg {
    transform: rotate(180deg);
  }
  button:active {
    background: var(--press);
  }
  @media (hover: hover) and (pointer: fine) {
    button:hover {
      background: var(--press);
    }
  }
  .rule {
    margin: 4px 0 14px;
    color: var(--ink-2);
    font-size: 14px;
    line-height: 1.55;
  }
</style>
