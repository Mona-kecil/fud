<script lang="ts">
  import type { Snippet } from "svelte";

  import { css } from "./style";
  import { formatUnsignedAmount } from "../../../app/money";
  import { type Against } from "../../../app/month";
  import { standing, cx, groupLabel, ink, getNota } from "./context";

  import Dot from "./Dot.svelte";
  import Rolling from "./Rolling.svelte";
  import Sign from "./Sign.svelte";

  import styles from "../../../app/nota/nota.module.css";

  let {
    row,
    top,
    pressed,
    usualLabel = "biasanya",
    onClick,
    children,
  }: {
    row: Against;
    top: number;
    pressed?: boolean;
    usualLabel?: string;
    onClick: () => void;
    children?: Snippet;
  } = $props();
  const nota = getNota();
  let { historyPending } = $derived(nota);
  let { text, level } = $derived(standing(row.amountMinor, row.usualMinor));
</script>

<button
  class={cx(styles.row, styles.againstRow)}
  style={css(ink(row.group))}
  aria-pressed={pressed}
  onclick={onClick}
>
  <span class={styles.rowText}>
    <span class={styles.line}>
      <Dot group={row.group} />
      <span class={styles.name}>{groupLabel(row.group)}</span>
      <Sign {level} />
      <span class={styles.leader}></span>
      <Rolling value={row.amountMinor} signed className={styles.amount} />
    </span>
    <span class={styles.againstTrack} aria-hidden="true">
      <span
        class={styles.againstBar}
        style={css({ width: `${(Math.max(0, row.amountMinor) / top) * 100}%` })}
      ></span>

      {#if !!row.usualMinor}
        <span class={styles.againstTick} style={css({ left: `${(row.usualMinor / top) * 100}%` })}
        ></span>
      {/if}
    </span>
    <span class={cx(styles.rowSub, styles.againstSub)} aria-hidden={historyPending}>
      <span class={styles.level} data-level={level ?? undefined}>
        {historyPending ? "\u00a0" : text}
      </span>

      {#if !!row.usualMinor}
        <span class={styles.num}>
          {usualLabel}
          {formatUnsignedAmount(row.usualMinor)}
        </span>
      {/if}
    </span>
    {@render children?.()}
  </span>
</button>
