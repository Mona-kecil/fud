<script lang="ts">
  import { monthLabel, shiftMonth } from "../../../app/month";

  import { getNota } from "./context";

  import styles from "../../../app/nota/nota.module.css";

  const nota = getNota();
  let { live, selectMonth } = $derived(nota);
  let earliest = $derived(nota.data?.earliestMonth ?? live.month);
  let months = $derived.by(() => {
    const values: string[] = [];
    for (let month = live.currentMonth; month >= earliest; month = shiftMonth(month, -1))
      values.push(month);
    if (!values.includes(live.month)) values.push(live.month);
    return values;
  });
</script>

<select
  class={styles.monthSelect}
  aria-label="Bulan transaksi"
  value={live.month}
  onchange={(event) => selectMonth(event.currentTarget.value)}
>
  {#each months as month (month)}
    <option value={month}>
      {monthLabel(month)}
    </option>
  {/each}
</select>
