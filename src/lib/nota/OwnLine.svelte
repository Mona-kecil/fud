<script lang="ts">
  import { formatUnsignedAmount } from "../../../app/money";

  import { cx, getNota } from "./context";

  import Dot from "./Dot.svelte";

  import styles from "../../../app/nota/nota.module.css";

  const nota = getNota();
  let own = $derived(nota.live.data!.groups.find(({ group }) => group === "own"));
</script>

{#if own}
  <p class={cx(styles.rowSub, styles.ownLine)}>
    <Dot group="own" />
    Rekening sendiri memindahkan{" "}
    <span class={styles.num}>{formatUnsignedAmount(own.amountMinor)}</span>. Di luar pengeluaran.
  </p>
{/if}
