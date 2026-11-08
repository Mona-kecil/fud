<script lang="ts">
  import type { Snippet } from "svelte";

  import { cx } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  let {
    children,
    id,
    className,
  }: {
    children: Snippet;
    id?: string;
    className?: string;
  } = $props();
</script>

<section class={styles.slipShadow} {id}>
  <div class={cx(styles.slip, className)}>{@render children?.()}</div>
</section>
