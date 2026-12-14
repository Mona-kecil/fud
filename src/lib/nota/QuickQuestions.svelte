<script lang="ts">
  import { onMount, tick } from "svelte";
  import { on } from "svelte/events";
  import { resolve } from "$app/paths";
  import { answerSpending, questions, type Question } from "../../../app/spendingAnswers";
  import { go, inPlace } from "./navigation";
  import TransactionRow from "./TransactionRow.svelte";
  import Icon from "./Icon.svelte";
  import { getNota, groupLabel } from "./context";
  import styles from "../../../app/nota/nota.module.css";
  let { inline = false }: { inline?: boolean } = $props();
  const nota = getNota();
  const day = $derived(Number(nota.live.today.slice(8)));
  const prompts = $derived(
    questions.filter(({ id }) => (id !== "week" || day >= 14) && (id !== "yesterday" || day >= 2)),
  );
  let expanded = $state<Question>();
  let limit = $state(3);
  const prefix = $props.id();
  const source = $derived(
    nota.live.home
      ? nota.live.history
        ? { ...nota.live.home, transactions: nota.live.history }
        : nota.live.history
      : nota.data,
  );
  $effect(() => {
    if (expanded && nota.live.historyStale) nota.live.requestHistory?.();
  });
  const local = $derived(
    source && expanded ? answerSpending(expanded, source, nota.live.today, groupLabel) : undefined,
  );
  async function toggleAnswer(id: Question, trigger: HTMLButtonElement) {
    const opening = expanded !== id;
    expanded = undefined;
    if (!opening) return;
    expanded = id;
    limit = 3;
    await tick();
    if (expanded !== id || !trigger.isConnected) return;
    // Keep the selected question in view when the previous answer above it closes.
    trigger.scrollIntoView({ block: "nearest" });
    document.getElementById(prefix + id + "-summary")?.scrollIntoView({ block: "nearest" });
  }

  function escape(event: KeyboardEvent) {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      document.querySelector('[aria-modal="true"]')
    )
      return;
    if (expanded) {
      const trigger = document.getElementById(prefix + expanded);
      expanded = undefined;
      trigger?.focus();
    } else return;
    event.preventDefault();
  }
  // Close the expanded answer before the surrounding command bar sees Escape.
  onMount(() => on(window, "keydown", escape, { capture: true }));
</script>

<div class="prompts">
  {#each prompts as prompt (prompt.id)}
    {@const open = expanded === prompt.id}
    <div class="question" class:open>
      <button
        class="trigger"
        id={prefix + prompt.id}
        aria-expanded={open}
        aria-controls={prefix + prompt.id + "-answer"}
        onclick={(event) => toggleAnswer(prompt.id, event.currentTarget)}
      >
        {prompt.label}<Icon name="ChevronRight" />
      </button>
      <div class="details" id={prefix + prompt.id + "-answer"} hidden={!open}>
        {#if open}{@render example()}{/if}
      </div>
    </div>
  {/each}
</div>
{#snippet example()}
  <div class="reply" id={expanded ? prefix + expanded + "-summary" : undefined} role="status">
    {#if source === null}<button class={styles.chip} onclick={() => nota.live.requestHistory?.()}
        >Riwayat belum termuat. Coba lagi</button
      >
    {:else if !source || nota.historyPending}Memperbarui pengeluaran…
    {:else}{local?.text}{/if}
  </div>
  {#if local && !nota.historyPending}
    {#if expanded === "month"}
      <a
        class={styles.chip}
        href={resolve(nota.href("reports"))}
        onclick={inPlace(() => go(nota.href("reports")))}>Lihat ringkasan bulan ini</a
      >
    {:else}
      {#each local.transactions.slice(0, limit) as transaction (transaction._id)}
        <TransactionRow {transaction} recent anchor={!inline} />
      {/each}
      {#if local.transactions.length > limit}<button
          class={styles.chip}
          onclick={() => (limit += 10)}>Lihat lainnya</button
        >{/if}
    {/if}
  {/if}
{/snippet}

<style>
  .trigger {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    touch-action: manipulation;
  }
  .open .trigger :global(svg) {
    transform: rotate(90deg);
  }
  .trigger {
    font-size: 16px;
    text-align: left;
    width: 100%;
    justify-content: space-between;
    padding: 14px 16px;
    min-height: 56px;
    font-weight: 600;
    border-radius: 12px;
  }
  .question {
    border-radius: 18px;
  }
  .open {
    background: var(--press);
  }
  .open .trigger {
    font-weight: 720;
  }
  .trigger:active {
    background: var(--press);
  }
  .details {
    padding: 0 16px 12px;
  }
  .details .reply {
    background: none;
    padding: 0;
    border-radius: 0;
    font-weight: 500;
    font-size: 16px;
    line-height: 1.55;
    margin: 0 0 6px;
    color: var(--ink-2);
  }
  .trigger :global(svg) {
    width: 17px;
    color: var(--ink-2);
  }
  @media (hover: hover) and (pointer: fine) {
    .trigger[aria-expanded="false"]:hover {
      background: var(--press);
    }
  }
</style>
