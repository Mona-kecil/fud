<script lang="ts">
  import { getNota } from "./context";

  import styles from "../../../app/nota/nota.module.css";
  import AgainstRow from "./AgainstRow.svelte";

  const nota = getNota();
  let { filter, showGroup } = $derived(nota);
  let rows = $derived(
    nota.live
      .data!.against.filter(({ amountMinor, usualMinor }) => amountMinor !== 0 || !!usualMinor)
      .sort((a, b) =>
        a.group === null ? 1 : b.group === null ? -1 : b.amountMinor - a.amountMinor,
      ),
  );
  let top = $derived(
    Math.max(1, ...rows.flatMap(({ amountMinor, usualMinor }) => [amountMinor, usualMinor ?? 0])),
  );
</script>

{#if rows.length === 0}
  <p class={styles.empty}>Belum ada pengeluaran bulan ini.</p>
{:else}
  {#each rows as row (row.group ?? "none")}
    <AgainstRow
      {row}
      {top}
      pressed={filter === row.group}
      onClick={() => showGroup(filter === row.group ? undefined : row.group)}
    />
  {/each}
{/if}
