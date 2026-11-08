<script lang="ts">
  import { defaultPreferences } from "../../../domain/preferences";
  import { summarizePayee } from "../../../domain/spendingRules";

  import { getNota } from "./context";

  import styles from "../../../app/nota/nota.module.css";
  import Payee from "./Payee.svelte";

  let { name }: { name: string } = $props();
  const nota = getNota();
  let { live, pendingGroups } = $derived(nota);
  let valid = $derived(name.trim().length > 0 && name.length <= 200);
  let payee = $derived(live.usePayee(valid ? name : "", live.today));
</script>

{#if !valid || payee === null}
  <p class={styles.lead}>Catatan belum dapat dimuat. Coba muat ulang.</p>
{:else if payee === undefined}
  <p class={styles.lead} role="status">Memuat penerima…</p>
{:else}
  {@const group = pendingGroups.get(payee.name)}

  {@const projected =
    group === undefined
      ? payee
      : {
          ...payee,
          ...summarizePayee(
            payee.transactions,
            group,
            payee.today,
            live.preferences?.bigThresholdMinor ?? defaultPreferences.bigThresholdMinor,
          ),
          suggestedGroup: null,
        }}

  {#key name}
    <Payee payee={projected} />
  {/key}
{/if}
