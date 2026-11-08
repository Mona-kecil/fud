<script lang="ts">
  import { css } from "./style";
  import { defaultPreferences } from "../../../domain/preferences";

  import { formatUnsignedAmount } from "../../../app/money";
  import { dayLabel } from "../../../app/month";
  import { cx, getNota } from "./context";

  import BigPaymentHelp from "./BigPaymentHelp.svelte";

  import Rolling from "./Rolling.svelte";

  import styles from "../../../app/nota/nota.module.css";

  const nota = getNota();
  let { live, historyPending } = $derived(nota);
  let data = $derived(nota.live.data!);
  let open = $state(false);
  let current = $derived(live.month === live.currentMonth);
</script>

<section class={styles.totalSummary} aria-label="Ringkasan pengeluaran">
  <p class={styles.totalLabel}>{current ? "Pengeluaran bulan ini" : "Total pengeluaran"}</p>
  <Rolling value={data.spentMinor} signed className={styles.totalAmount} />

  {#if data.spentMinor > 0 && data.everydayMinor >= 0 && data.bigMinor >= 0}
    <div class={styles.splitBar} aria-hidden="true">
      <span style={css({ flexGrow: data.everydayMinor })}></span>
      <span style={css({ flexGrow: data.bigMinor })}></span>
    </div>
  {/if}

  <div class={styles.totalBreakdown}>
    <div>
      <span class={styles.breakdownLabel}>Harian</span>
      <Rolling value={data.everydayMinor} signed className={styles.amount} />
    </div>
    <div>
      <div class={styles.breakdownHeading}>
        <span class={styles.breakdownLabel}>Pembayaran besar</span>
        <BigPaymentHelp
          threshold={live.preferences?.bigThresholdMinor ?? defaultPreferences.bigThresholdMinor}
        />
      </div>
      <Rolling value={data.bigMinor} signed className={styles.amount} />
    </div>
  </div>

  {#if historyPending}
    <p class={styles.rule} aria-hidden="true">
      {"\u00a0"}
    </p>
  {:else if data.normalMinor !== null}
    <p class={styles.rule}>
      {current
        ? `Harian biasanya sampai ${dayLabel(live.today, false)}`
        : "Harian biasanya sebulan"}
      : <span class={styles.num}>{formatUnsignedAmount(data.normalMinor)}</span>
    </p>
  {/if}

  <button
    class={cx(styles.chip, styles.ruleToggle)}
    aria-expanded={open}
    onclick={() => (open = !open)}
  >
    {open ? "Tutup perhitungan" : "Cara Fud menghitung"}
  </button>

  {#if open}
    <p class={styles.rule}>
      Pengeluaran menghitung pembayaran IDR dikurangi pengembalian dana, di luar transfer ke
      rekening sendiri. Pembayaran mulai{" "}
      {formatUnsignedAmount(
        live.preferences?.bigThresholdMinor ?? defaultPreferences.bigThresholdMinor,
      )}{" "}
      masuk pembayaran besar. Sisanya masuk harian. Kebiasaan memakai median harian dari hingga enam bulan
      sebelumnya pada tanggal yang sama, setelah tersedia tiga bulan.
    </p>
  {/if}
</section>
