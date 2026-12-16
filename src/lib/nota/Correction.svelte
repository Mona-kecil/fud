<script lang="ts">
  import { groups, type GroupId } from "../../../domain/groups";
  import { displayName } from "../../../app/month";
  import { categoryLabel, getNota, groupLabel, type PayeeData } from "./context";
  import GroupIcon from "./GroupIcon.svelte";
  import styles from "../../../app/nota/nota.module.css";
  import UndoCorrection from "./UndoCorrection.svelte";
  let { payee }: { payee: PayeeData } = $props();
  const nota = getNota();
  let open = $state(false);
  let choice = $state<GroupId | null>();
  const saving = $derived(
    nota.pendingGroups.has(payee.name) ||
      (nota.undo.pending && nota.undo.receipt?.name === payee.name),
  );
  const shown = $derived(payee.group ?? payee.automaticGroup ?? null);
  const guessed = $derived(payee.group === null && !!payee.automaticGroup);
  const offered = $derived(
    payee.group === null && !payee.automaticGroup ? payee.suggestedGroup : null,
  );
  const own = $derived(payee.group === "own");
  const name = $derived(displayName(payee.counterparty) || "penerima ini");
  const pressed = $derived(choice === undefined ? shown : choice);

  function pick(group: GroupId | null) {
    choice = group === payee.group ? undefined : group;
  }
  function save() {
    if (choice === undefined || saving) return;
    nota.saveGroup({ name: payee.name, counterparty: payee.counterparty }, choice);
    choice = undefined;
    open = false;
  }
</script>

<button
  class="current"
  aria-expanded={open}
  aria-controls="category-choices"
  disabled={saving}
  onclick={() => (open = !open)}
>
  <GroupIcon group={shown} />
  <span class="label">
    {categoryLabel(shown)}{#if own}<small>&nbsp;· tidak dihitung</small>{:else if guessed}<small
        >&nbsp;· tebakan Fud</small
      >{/if}
  </span>
  <small class="change">{saving ? "Menyimpan…" : "Ubah"}</small>
</button>
{#if offered && !open && !saving}
  <button
    class="offer"
    onclick={() => nota.saveGroup({ name: payee.name, counterparty: payee.counterparty }, offered)}
    >Jadikan {groupLabel(offered)}</button
  >
{/if}
{#if open && !saving}
  <div id="category-choices" class="choices">
    <div role="group" aria-label="Kategori" class="grid">
      {#each groups as { id } (id)}
        <button class="option" aria-pressed={pressed === id} onclick={() => pick(id)}
          >{groupLabel(id)}</button
        >
      {/each}
      {#if payee.group !== null}
        <button class="option" aria-pressed={pressed === null} onclick={() => pick(null)}
          >Tebakan Fud</button
        >
      {/if}
    </div>
    {#if choice !== undefined}
      <p role="status">
        {#if choice === "own"}Semua transaksi lama dan baru dengan {name} akan dikeluarkan dari pengeluaran.
        {:else if choice === null}Fud akan mengenali kembali semua transaksi lama dan baru dengan {name}
          secara otomatis.{#if own}
            Transaksi rupiahnya akan masuk pengeluaran lagi.{/if}
        {:else}Fud akan mencatat semua transaksi lama dan baru dengan {name} sebagai {groupLabel(
            choice,
          )}.{#if own}
            Transaksi rupiahnya akan masuk pengeluaran lagi.{/if}
        {/if}
      </p>
      <button class="{styles.button} save" onclick={save}>Simpan</button>
    {/if}
  </div>
{/if}
{#if !open && nota.undo.receipt?.name === payee.name && !nota.pendingGroups.has(payee.name)}
  <UndoCorrection />
{/if}

<style>
  .current {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 52px;
    margin: 14px 0 14px;
    padding: 0 16px 0 12px;
    border-radius: 16px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--rule);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    transition: transform 140ms var(--ease-out);
  }
  .current:active {
    transform: scale(0.99);
  }
  .current:disabled {
    cursor: default;
    transform: none;
  }
  .offer {
    display: block;
    min-height: 44px;
    margin: -6px 0 14px;
    padding: 0 18px;
    border-radius: 22px;
    background: var(--yellow);
    color: var(--on-yellow);
    font: inherit;
    font-size: 14px;
    font-weight: 650;
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    transition: transform 140ms var(--ease-out);
  }
  .offer:active {
    transform: scale(0.97);
  }
  .label {
    flex: 1;
    min-width: 0;
    font-size: 16px;
    font-weight: 650;
    letter-spacing: -0.015em;
    overflow-wrap: anywhere;
  }
  small {
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ink-2);
  }
  .change {
    flex: none;
    font-weight: 650;
    color: var(--ink);
  }
  .choices {
    margin: 0 0 18px;
  }
  .grid {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-block: 10px;
  }
  .option {
    min-height: 44px;
    padding: 0 14px;
    border-radius: 22px;
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--rule);
    color: var(--ink);
    font: inherit;
    font-size: 14px;
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
    transition:
      transform 140ms var(--ease-out),
      background-color 140ms ease;
  }
  .option:active {
    transform: scale(0.97);
  }
  .option[aria-pressed="true"] {
    background: var(--yellow);
    color: var(--on-yellow);
    font-weight: 650;
    box-shadow: none;
  }
  p {
    display: block;
    font-size: 15px;
    line-height: 1.5;
    margin-block: 10px;
    overflow-wrap: anywhere;
  }
  .save {
    width: 100%;
  }
</style>
