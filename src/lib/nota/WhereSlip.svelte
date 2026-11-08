<script lang="ts">
  import { css } from "./style";
  import { formatUnsignedAmount } from "../../../app/money";
  import { dayLabel } from "../../../app/month";
  import { getNota } from "./context";

  import Mosaic from "./Mosaic.svelte";

  import Slip from "./Slip.svelte";
  import styles from "../../../app/nota/nota.module.css";
  import ViewSwitch from "./ViewSwitch.svelte";
  import SignKey from "./SignKey.svelte";
  import TallyRows from "./TallyRows.svelte";
  import OwnLine from "./OwnLine.svelte";

  const nota = getNota();
  let { live, view, filter, showGroup, historyPending } = $derived(nota);
  let data = $derived(nota.live.data!);
  let { month, currentMonth, today } = $derived(live);
  let current = $derived(month === currentMonth);
  let counted = $derived(data.groups.filter(({ group }) => group !== "own"));
  let paid = $derived(counted.reduce((sum, { amountMinor }) => sum + Math.max(0, amountMinor), 0));
  let back = $derived(counted.reduce((sum, { amountMinor }) => sum - Math.min(0, amountMinor), 0));
</script>

{#snippet note()}
  {#if view === "blocks"}
    {#if back > 0}
      Bagian dari <span class={styles.num}>{formatUnsignedAmount(paid)}</span> sebelum{" "}
      <span class={styles.num}>{formatUnsignedAmount(back)}</span> dikembalikan
    {:else}
      Bagian dari <span class={styles.num}>{formatUnsignedAmount(data.spentMinor)}</span>{" "} pengeluaran
    {/if}
  {:else if historyPending}
    Memperbarui pembanding…
  {:else if current}
    Dibanding kebiasaan sampai {dayLabel(today, false)}
  {:else}
    Dibanding kebiasaan sebulan
  {/if}
{/snippet}

<Slip>
  <header class={styles.slipHead} style={css({ alignItems: "center", marginBottom: 0 })}>
    <h2 class={styles.slipTitle}>Kategori</h2>
    <ViewSwitch />
  </header>
  <div class={styles.whereNote}>
    <span role={historyPending ? "status" : undefined}>{@render note()}</span>

    {#if filter !== undefined}
      <button class={styles.chip} onclick={() => showGroup(undefined)}> Tampilkan semua </button>
    {:else if !historyPending}
      <SignKey />
    {/if}
  </div>

  {#key view}
    <div class={styles.swap}>
      {#if view === "blocks"}
        <Mosaic groups={data.groups} against={data.against} />
      {:else}
        <TallyRows />
      {/if}
    </div>
  {/key}

  <OwnLine />
</Slip>
