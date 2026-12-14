<script lang="ts">
  import type { AskResult, Evidence } from "../../../domain/ask";
  import { dayLabel, displayName } from "../../../app/month";
  import { netAmount } from "../../../app/money";
  import { categoryLabel, getNota } from "./context";
  import Icon from "./Icon.svelte";
  import { Markdown } from "@ruckc/truss-markdown";
  import UndoCorrection from "./UndoCorrection.svelte";
  import styles from "../../../app/nota/nota.module.css";

  let { result }: { result: AskResult } = $props();
  const nota = getNota();
  const prefix = $props.id();
  let approved = $state<string[]>([]);
  let undo = $state<Record<string, "pending" | "done" | "failed">>({});

  const labels: Record<string, string> = {
    spent: "Pengeluaran",
    count: "Jumlah",
    avg_spent: "Rata-rata",
    incoming: "Masuk",
    median: "Median",
    median_groups: "Kelompok",
    merchant: "Penerima",
    category: "Kategori",
    day: "Hari",
    weekday: "Hari",
    week: "Pekan",
    month: "Bulan",
    hour: "Jam",
    date: "Tanggal",
    time: "Waktu",
    amount: "Nominal",
    kind: "Jenis",
  };
  const suffixes: [string, string][] = [
    ["_delta_pct", " selisih %"],
    ["_delta", " selisih"],
    ["_previous", " sebelumnya"],
  ];
  const plain = new Set(["count", "hour", "median_groups"]);
  const text = new Set([
    "merchant",
    "category",
    "day",
    "weekday",
    "week",
    "month",
    "date",
    "time",
    "kind",
  ]);

  function base(column: string) {
    for (const [suffix] of suffixes)
      if (column.endsWith(suffix)) return column.slice(0, -suffix.length);
    return column;
  }
  function heading(column: string) {
    const suffix = suffixes.find(([end]) => column.endsWith(end));
    return (labels[base(column)] ?? column) + (suffix?.[1] ?? "");
  }
  function cell(column: string, value: string | number | null) {
    if (value === null) return "–";
    if (typeof value === "string") return value;
    if (column.endsWith("_delta_pct"))
      return `${value < 0 ? "−" : ""}${Math.abs(value).toLocaleString("id-ID")}%`;
    return plain.has(base(column)) || text.has(base(column))
      ? String(value)
      : netAmount(value * 100);
  }
  const period = ({ from, to }: { from: string; to: string }) =>
    from === to ? dayLabel(from, false) : `${dayLabel(from, false)} – ${dayLabel(to, false)}`;
  const shortExpression = (expr: string) => (expr.length > 60 ? expr.slice(0, 57) + "…" : expr);
  const columns = (item: Extract<Evidence, { kind: "query" }>) =>
    Object.keys(item.rows[0] ?? item.total ?? {});

  function approve(payee: string, to: (typeof result.proposals)[number]["to"]) {
    if (approved.includes(payee)) return;
    approved = [...approved, payee];
    nota.saveGroup({ name: payee, counterparty: payee }, to);
  }
  async function revert(id: string) {
    const send = nota.live.undoCorrection;
    if (!send || undo[id] === "pending") return;
    undo[id] = "pending";
    try {
      await send(id);
      undo[id] = "done";
    } catch {
      undo[id] = "failed";
    }
  }
</script>

<Markdown
  text={result.answer}
  logLanguages={[]}
  labels={{
    copyCode: "Salin kode",
    copied: "Disalin",
    copyFailed: "Gagal menyalin",
    plainText: "Teks",
    codeRegion: (language) => "Kode " + language,
    table: (columns, rows) => "Tabel, " + columns + " kolom dan " + rows + " baris",
  }}
>
  {#snippet link({ children })}{@render children()}{/snippet}
</Markdown>

{#each result.proposals as proposal (proposal.payee)}
  {@const name = displayName(proposal.payee) || proposal.payee}
  <section class="card" aria-labelledby="{prefix}-{proposal.payee}">
    <p id="{prefix}-{proposal.payee}">
      <strong>{name}</strong>
      <span>{categoryLabel(proposal.from)} → {categoryLabel(proposal.to)}</span>
      <small>{proposal.affectedCount} transaksi, lama dan baru</small>
    </p>
    {#if nota.pendingGroups.has(proposal.payee)}
      <p role="status">Menyimpan…</p>
    {:else if approved.includes(proposal.payee)}
      {#if nota.undo.receipt?.name === proposal.payee}
        <UndoCorrection />
      {:else}
        <p role="status">Tersimpan</p>
      {/if}
    {:else}
      <button
        class={styles.button}
        aria-describedby="{prefix}-{proposal.payee}"
        onclick={() => approve(proposal.payee, proposal.to)}>Setujui</button
      >
    {/if}
  </section>
{/each}

{#each result.changes as change (change.id)}
  {@const name = displayName(change.payee) || change.payee}
  <section class="card" aria-labelledby="{prefix}-{change.id}">
    <p id="{prefix}-{change.id}">
      <strong>{name}</strong>
      <span>{categoryLabel(change.from)} → {categoryLabel(change.to)}</span>
      <small>{undo[change.id] === "done" ? "Dibatalkan" : "Tersimpan"}</small>
    </p>
    {#if undo[change.id] === "failed"}
      <p role="alert" class={styles.failure}>Belum dibatalkan. Periksa catatan terbaru.</p>
    {/if}
    {#if undo[change.id] !== "done" && nota.live.undoCorrection}
      <button
        class={styles.chip}
        aria-describedby="{prefix}-{change.id}"
        disabled={undo[change.id] === "pending"}
        onclick={() => revert(change.id)}
        >{undo[change.id] === "pending" ? "Membatalkan…" : "Batalkan"}</button
      >
    {/if}
  </section>
{/each}

{#if result.evidence.length}
  <details class="evidence">
    <summary>Perhitungan <Icon name="ChevronRight" /></summary>
    {#each result.evidence as item, index (index)}
      {#if item.kind === "calc"}
        <p class="calc">
          <code>{shortExpression(item.expr)}</code> =
          <strong>{item.result.toLocaleString("id-ID")}</strong>
        </p>
      {:else}
        <figure>
          <figcaption>
            {period(item.period)}{item.period.partial ? " · sampai hari ini" : ""}
          </figcaption>
          <div class="scroll">
            <table>
              <thead>
                <tr>
                  {#each columns(item) as column (column)}<th scope="col">{heading(column)}</th
                    >{/each}
                </tr>
              </thead>
              <tbody>
                {#each item.rows as row, rowIndex (rowIndex)}
                  <tr>
                    {#each columns(item) as column (column)}<td
                        >{cell(column, row[column] ?? null)}</td
                      >{/each}
                  </tr>
                {/each}
                {#if item.total && item.rows.length}
                  <tr class="total">
                    {#each columns(item) as column, i (column)}
                      <td
                        >{i === 0 && !(column in item.total)
                          ? "Total"
                          : cell(column, item.total[column] ?? null)}</td
                      >
                    {/each}
                  </tr>
                {:else if item.total}
                  <tr>
                    {#each Object.keys(item.total) as column (column)}<th scope="col"
                        >{heading(column)}</th
                      >{/each}
                  </tr>
                  <tr>
                    {#each Object.entries(item.total) as [column, value] (column)}<td
                        >{cell(column, value)}</td
                      >{/each}
                  </tr>
                {/if}
              </tbody>
            </table>
          </div>
          {#if item.more > 0}<small>Masih ada {item.more} baris lagi.</small>{/if}
        </figure>
      {/if}
    {/each}
  </details>
{/if}

<style>
  .card {
    margin: 14px 0 0;
    padding: 12px 14px;
    border-radius: 16px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--rule);
    font-size: 15px;
    font-weight: 500;
    letter-spacing: 0;
    line-height: 1.45;
  }
  .card p {
    margin: 0 0 10px;
  }
  .card p:last-child {
    margin-bottom: 0;
  }
  .card strong,
  .card span,
  .card small {
    display: block;
  }
  .card span {
    color: var(--ink-2);
  }
  small {
    font-size: 13px;
    font-weight: 450;
    letter-spacing: 0;
    color: var(--ink-2);
  }
  .evidence {
    margin-top: 14px;
    font-size: 13px;
    font-weight: 450;
    letter-spacing: 0;
    line-height: 1.45;
    color: var(--ink-2);
  }
  summary :global(svg) {
    width: 16px;
    margin-left: 5px;
  }
  details[open] summary :global(svg) {
    transform: rotate(90deg);
  }
  summary {
    min-height: 44px;
    display: flex;
    align-items: center;
    cursor: pointer;
    font-weight: 600;
    color: var(--ink);
  }
  figure {
    margin: 0 0 14px;
  }
  figcaption {
    margin-bottom: 4px;
  }
  .scroll {
    overflow-x: auto;
    overscroll-behavior-x: contain;
  }
  table {
    border-collapse: collapse;
    width: 100%;
    font-variant-numeric: tabular-nums;
  }
  th,
  td {
    padding: 4px 10px 4px 0;
    text-align: left;
    white-space: nowrap;
    font-weight: 450;
  }
  th {
    color: var(--ink-2);
    font-weight: 600;
  }
  td {
    color: var(--ink);
  }
  .total td {
    font-weight: 650;
    border-top: 1px solid var(--rule);
  }
  .calc {
    margin: 0 0 8px;
    overflow-wrap: anywhere;
  }
  code {
    font-size: 12px;
  }
</style>
