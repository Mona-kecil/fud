<script lang="ts">
  import { ChatStatus } from "@ruckc/truss-chat";
  import type { ChatStep } from "../../../domain/ask";
  import { dayLabel } from "../../../app/month";
  import Icon from "./Icon.svelte";
  let { steps }: { steps: ChatStep[] } = $props();
  function label(step: ChatStep) {
    switch (step.kind) {
      case "model":
        return step.round === 1 ? "Menunggu DeepSeek" : "Menunggu DeepSeek · putaran " + step.round;
      case "query":
        return "Membaca transaksi";
      case "read":
        return (
          dayLabel(step.from, false) +
          (step.from === step.to ? "" : " – " + dayLabel(step.to, false)) +
          (step.rows ? " · " + step.rows + " baris hasil" : " · ringkasan")
        );
      case "calc":
        return "Menghitung angka";
      case "category":
        return "Memeriksa perubahan kategori";
      case "save":
        return "Menyimpan obrolan";
    }
  }
  const current = $derived(steps.at(-1));
</script>

<div class="progress">
  <ChatStatus label={(current ? label(current) : "Mengirim pertanyaan") + "…"} />
  {#if steps.length > 1}
    <details>
      <summary>{steps.length - 1} langkah selesai</summary>
      {#each steps.slice(0, -1) as step, i (i)}
        <p><Icon name="CheckIcon" />{label(step)}</p>
      {/each}
    </details>
  {/if}
</div>

<style>
  .progress {
    font-size: 15px;
    line-height: 1.6;
  }

  p {
    display: flex;
    align-items: center;
    gap: 9px;
  }
  details {
    color: var(--ink-2);
    font-size: 13px;
  }
  summary {
    cursor: pointer;
    line-height: 44px;
  }
  p :global(svg) {
    width: 16px;
    color: var(--g-groceries);
  }
</style>
