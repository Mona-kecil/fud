<script lang="ts">
  import { getNota } from "./context";

  import Pace from "./Pace.svelte";

  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";

  const nota = getNota();
  let { live, historyPending } = $derived(nota);
  let data = $derived(nota.data!);
</script>

{#if data.spentPace}
  <Slip>
    <SlipHead title="Pengeluaran kumulatif" />

    {#key live.month}
      <Pace
        month={live.month}
        current={live.month === live.currentMonth}
        amounts={data.spentPace.amounts}
        usual={data.spentPace.usual}
        rules={data.rules}
        pending={historyPending}
      />
    {/key}
  </Slip>
{/if}
