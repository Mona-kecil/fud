<script lang="ts">
  import { getNota } from "./context";

  import Pace from "./Pace.svelte";

  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";

  const nota = getNota();
  let { live, historyPending } = $derived(nota);
  let data = $derived(nota.live.data!);
</script>

<Slip>
  <SlipHead title="Pengeluaran harian" />

  {#key live.month}
    <Pace
      month={live.month}
      current={live.month === live.currentMonth}
      everyday={data.pace.everydayMinor}
      usual={data.pace.normalMinor}
      pending={historyPending}
    />
  {/key}
</Slip>
