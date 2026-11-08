<script lang="ts">
  import { formatUnsignedAmount, netAmount } from "../../../app/money";
  import { dayLabel, type TrendsData } from "../../../app/month";
  import { standing, groupLabel } from "./context";
  import Rolling from "./Rolling.svelte";

  import styles from "../../../app/nota/nota.module.css";

  let { trends }: { trends: TrendsData } = $props();
  let ranked = $derived(
    trends.groups
      .flatMap((row) =>
        row.usualMinor === null
          ? []
          : [
              {
                ...row,
                usualMinor: row.usualMinor,
                gap: row.amountMinor - Math.max(0, row.usualMinor),
              },
            ],
      )
      .sort((a, b) => b.gap - a.gap),
  );
  let lead = $derived(ranked[0]);
  let by = $derived(dayLabel(trends.today, false));
  let { text, level } = $derived(standing(lead?.amountMinor ?? 0, lead?.usualMinor ?? null));
</script>

{#if !lead}
  <p class={styles.answer}>Pembanding tersedia setelah ada tiga bulan sebelumnya.</p>
{:else if lead.gap <= 0 || text === "Sesuai kebiasaan"}
  {@const fresh = trends.groups.some(
    ({ usualMinor, amountMinor }) => usualMinor === null && amountMinor > 0,
  )}

  <p class={styles.answer}>
    {fresh
      ? "Kategori dengan pembanding tidak melebihi kebiasaan"
      : "Semua kategori tidak melebihi kebiasaan"}{" "}
    sampai {by}.
  </p>
{:else if lead.usualMinor <= 0}
  <p class={styles.answer}>
    {groupLabel(lead.group)} mencapai <Rolling value={lead.amountMinor} /> sampai {by}.
  </p>
  <p class={styles.lead}>Biasanya belum ada pengeluaran pada tanggal ini.</p>
{:else}
  <p class={styles.answer}>
    {groupLabel(lead.group)} mencapai{" "}
    <span class={styles.level} data-level={level ?? undefined}>
      <Rolling value={lead.gap} />
    </span>{" "}
    di atas kebiasaan.
  </p>
  <p class={styles.lead}>
    <strong class={styles.num}>{netAmount(lead.amountMinor)}</strong> sampai {by}, biasanya{" "}
    <strong class={styles.num}>{formatUnsignedAmount(lead.usualMinor)}</strong>.
  </p>
{/if}
