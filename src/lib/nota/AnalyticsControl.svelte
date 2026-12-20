<script lang="ts">
  import { read, setAnalytics } from "../data";
  import styles from "../../../app/nota/nota.module.css";

  let enabled = $state<boolean | null>(null);
  let failed = $state(false);
  $effect(() => {
    let active = true;
    read<{ enabled: boolean }>("analytics")
      .then((result) => {
        if (active && typeof result.enabled === "boolean") enabled = result.enabled;
      })
      .catch(() => {
        if (active) failed = true;
      });
    return () => {
      active = false;
    };
  });
  async function change(next: boolean) {
    const previous = enabled;
    enabled = next;
    failed = false;
    try {
      await setAnalytics(next);
    } catch {
      enabled = previous;
      failed = true;
    }
  }
</script>

{#if enabled !== null}
  <label class={styles.aiAccess}>
    <input
      type="checkbox"
      checked={enabled}
      onchange={(event) => void change(event.currentTarget.checked)}
    />
    <span>Bagikan data pemakaian anonim</span>
  </label>
{/if}
{#if failed}
  <p role="alert">Pilihan belum tersimpan. Coba lagi.</p>
{/if}
