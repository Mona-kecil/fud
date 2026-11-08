<script lang="ts">
  import { useRolling } from "./hooks.svelte";

  import { formatUnsignedAmount, netAmount } from "../../../app/money";

  import { cx } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  let {
    value,
    currency = "IDR",
    signed = false,
    className,
  }: {
    value: number;
    currency?: string;
    signed?: boolean;
    className?: string;
  } = $props();
  const shown = useRolling(() => value);
  let text = $derived(
    signed ? netAmount(shown.current, currency) : formatUnsignedAmount(shown.current, currency),
  );
</script>

<span class={cx(styles.num, className)}>{text}</span>
