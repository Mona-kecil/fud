<script lang="ts">
  import type { Level } from "../../../app/standing";
  import { cx } from "./context";
  import styles from "../../../app/nota/nota.module.css";

  let { level, className }: { level: Level; className?: string } = $props();
</script>

{#if level === "far" || level === "above"}
  <svg
    class={cx(styles.sign, className)}
    data-level={level}
    viewBox="0 0 16 16"
    role="img"
    aria-label={level === "far" ? "Jauh di atas kebiasaan" : "Di atas kebiasaan"}
  >
    {#if level === "far"}
      <circle cx="8" cy="8" r="7" />
    {:else}
      <path d="M8 1.5 15 14.5H1z" stroke-linejoin="round" />
    {/if}

    <path class={styles.signMark} d={level === "far" ? "M8 4.2v4.6" : "M8 6v4"} />
    <circle class={styles.signDot} cx="8" cy={level === "far" ? 11.4 : 12.3} r="1" />
  </svg>
{/if}
