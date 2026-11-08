<script lang="ts">
  import { onMount, untrack } from "svelte";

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
    // A net total can dip below zero when refunds outweigh payments.
    signed?: boolean;
    className?: string;
  } = $props();
  let shown = $state(untrack(() => value));
  let current = untrack(() => value);
  let reduce = $state(false);

  onMount(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      reduce = query.matches;
    };
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  });

  // Invert the existing cubic-bezier(.23, 1, .32, 1) to retain the totals' timing.
  function ease(progress: number) {
    let low = 0;
    let high = 1;
    for (let step = 0; step < 18; step++) {
      const t = (low + high) / 2;
      const x = 3 * (1 - t) ** 2 * t * 0.23 + 3 * (1 - t) * t ** 2 * 0.32 + t ** 3;
      if (x < progress) low = t;
      else high = t;
    }
    return 1 - (1 - (low + high) / 2) ** 3;
  }

  $effect(() => {
    const target = value;
    if (current === target) return;
    if (reduce) {
      current = target;
      shown = target;
      return;
    }
    const from = current;
    const start = performance.now();
    let frame: number;
    const update = (now: number) => {
      const progress = Math.min(1, (now - start) / 420);
      current = progress === 1 ? target : from + (target - from) * ease(progress);
      shown = Math.round(current);
      if (progress < 1) frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frame);
  });
  let text = $derived(signed ? netAmount(shown, currency) : formatUnsignedAmount(shown, currency));
</script>

<span class={cx(styles.num, className)}>{text}</span>
