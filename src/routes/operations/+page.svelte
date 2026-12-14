<script lang="ts">
  import { resolve } from "$app/paths";
  import { aiFeatures, type ApiEndpoint } from "../../../domain/operations";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();
  const endpoints = {
    home: "Home",
    changes: "Home · unchanged",
    dashboard: "Reports",
    gmail: "Gmail status",
    history: "Transactions",
    chat: "AI chat",
    chats: "Chat history",
  };
  const features = { ask: "Ask Fud", category: "Merchant recognition", receipt: "Receipt parsing" };
  const jobs = {
    gmail: "Gmail imports",
    merchant: "Merchant recognition",
    alert: "Push alerts",
    maintenance: "Maintenance",
  };
  const labels = { p95: "p95 latency", errors: "5xx outcomes", limited: "Rate limits" };
  const number = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
  const money = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  });
  const date = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  });
  const time = (value: number) => date.format(value);
  const bound = (value: number | null, unit: string) =>
    value === null ? "—" : (value < 0 ? "> " : "≤ ") + number.format(Math.abs(value)) + " " + unit;
  const cost = (nanoUsd: number, priced: number) => (priced ? money.format(nanoUsd / 1e9) : "—");
  const coverage = (reported: number, total: number) =>
    number.format(reported) + " / " + number.format(total);
  const windowQuery = $derived(data.hours === 168 ? "?hours=168" : "");

  let selected = $state<ApiEndpoint>("home");
  let measure = $state<keyof typeof labels>("p95");
  const route = $derived(data.routes.find((row) => row.endpoint === selected));
  const home = $derived(data.routes.find((row) => row.endpoint === "home"));
  const apiErrors = $derived(data.routes.reduce((sum, row) => sum + row.errors, 0));
  const limited = $derived(data.routes.reduce((sum, row) => sum + row.limited, 0));
  const jobFailures = $derived(data.background.reduce((sum, row) => sum + row.failed, 0));
  const calls = $derived(data.usage.reduce((sum, row) => sum + row.calls, 0));
  const priced = $derived(data.usage.reduce((sum, row) => sum + row.priced, 0));
  const spend = $derived(data.usage.reduce((sum, row) => sum + row.nanoUsd, 0));
  const lag = $derived(
    data.gmail.oldest === null
      ? null
      : Math.max(0, Math.floor((data.now - data.gmail.oldest) / 60000)),
  );
  const byHour = $derived(new Map(route?.hours.map((row) => [row.at, row])));
  const buckets = $derived(
    Array.from({ length: data.hours }, (_, index) => {
      const at = data.since + index * 3600000;
      const value = byHour.get(at)?.[measure] ?? null;
      const label =
        value === null
          ? "No sample"
          : measure === "p95"
            ? bound(value, "ms")
            : number.format(value);
      return { at, value, label };
    }),
  );
  const chartMax = $derived(Math.max(1, ...buckets.map((point) => Math.abs(point.value ?? 0))));
  const daily = $derived.by(() => {
    if (!data.day) return [];
    const today = data.day;
    const grouped = new Map<string, typeof data.aiDaily>();
    for (const row of data.aiDaily) {
      const rows = grouped.get(row.day) ?? [];
      rows.push(row);
      grouped.set(row.day, rows);
    }
    return Array.from({ length: Number(today.slice(8)) }, (_, index) => {
      const day = today.slice(0, 7) + "-" + String(index + 1).padStart(2, "0");
      const rows = grouped.get(day) ?? [];
      return {
        day,
        rows,
        calls: rows.reduce((sum, row) => sum + row.calls, 0),
        failed: rows.reduce((sum, row) => sum + row.failed, 0),
        priced: rows.reduce((sum, row) => sum + row.priced, 0),
        spend: rows.reduce((sum, row) => sum + row.nanoUsd, 0),
      };
    });
  });
  let aiMetric = $state<"calls" | "cost">("calls");
  const aiMax = $derived(
    Math.max(1, ...daily.map((point) => (aiMetric === "calls" ? point.calls : point.spend))),
  );
</script>

<svelte:head>
  <title>Fud Operations</title>
  <meta name="robots" content="noindex,nofollow" />
</svelte:head>

<main lang="en">
  <header>
    <div>
      <a class="home" href={resolve("/[[screen=screen]]", {})}>← Fud</a>
      <h1>Operations <span>{data.environment}</span></h1>
      <p>
        Snapshot at <time datetime={new Date(data.now).toISOString()}>{time(data.now)} WIB</time>
      </p>
    </div>
    <div class="controls">
      <nav aria-label="Telemetry window">
        <a href={resolve("/operations")} aria-current={data.hours === 24 ? "page" : undefined}
          >24 hours</a
        >
        <a
          href={resolve("/operations?hours=168")}
          aria-current={data.hours === 168 ? "page" : undefined}>7 days</a
        >
      </nav>
      <a class="action" data-sveltekit-reload href={resolve(`/operations${windowQuery}`)}>Refresh</a
      >
    </div>
  </header>

  <div class="overview">
    <a href="#api" class="stat"
      ><span>Home latency · p95</span><strong
        class:alert={home?.p95 != null && (home.p95 < 0 || home.p95 >= 100)}
        >{bound(home?.p95 ?? null, "ms")}</strong
      ><small>Worker target &lt; 100 ms</small></a
    >
    <a href="#api" class="stat"
      ><span>API failures</span><strong class:alert={apiErrors > 0}
        >{number.format(apiErrors)}</strong
      ><small>{number.format(limited)} rate-limited</small></a
    >
    <a href="#background" class="stat"
      ><span>Oldest Gmail sync</span><strong class:alert={data.gmail.late > 0}
        >{lag === null ? "—" : number.format(lag) + " min"}</strong
      ><small>{data.gmail.late} of {data.gmail.connections} over 75 min behind</small></a
    >
    <a href="#ai" class="stat"
      ><span>Reported AI spend · MTD</span><strong>{cost(spend, priced)}</strong><small
        >Cost reported for {coverage(priced, calls)} calls</small
      ></a
    >
  </div>

  <section id="api" aria-labelledby="api-title">
    <div class="section-head">
      <div>
        <h2 id="api-title">API and D1</h2>
        <p>
          {time(data.since)} – {time(data.now)} WIB · Current success sampling 1 in {data.every}
        </p>
      </div>
      <div class="controls">
        <label
          >Endpoint <select bind:value={selected}>
            {#each data.routes as row (row.endpoint)}<option value={row.endpoint}
                >{endpoints[row.endpoint]}</option
              >{/each}
          </select></label
        >
        <label
          >Metric <select bind:value={measure}>
            {#each Object.entries(labels) as [key, label] (key)}<option value={key}>{label}</option
              >{/each}
          </select></label
        >
      </div>
    </div>
    {#if route?.hours.length}
      <div class="plot">
        <div class="axis">
          <h3>{endpoints[selected]} · {labels[measure]}</h3>
          <span>{chartMax}{measure === "p95" ? " ms" : ""}</span>
        </div>
        <div
          class="bars"
          class:outcomes={measure !== "p95"}
          aria-hidden="true"
          style:grid-template-columns={"repeat(" + buckets.length + ",minmax(0,1fr))"}
          style:column-gap={data.hours === 168 ? "0" : undefined}
        >
          {#each buckets as point (point.at)}
            <div class="bin" title={time(point.at) + " WIB · " + point.label}>
              <i style:height={(Math.abs(point.value ?? 0) / chartMax) * 100 + "%"}></i>
            </div>
          {/each}
        </div>
        <div class="axis"><span>{time(data.since)}</span><span>{time(data.now)} WIB</span></div>
        <details>
          <summary>Hourly data</summary>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to scroll the table.) -->
          <div class="table-scroll" role="region" aria-label="Hourly API metrics" tabindex="0">
            <table>
              <thead
                ><tr
                  ><th scope="col">Hour (WIB)</th><th scope="col">Samples</th><th scope="col"
                    >p95</th
                  ><th scope="col">5xx</th><th scope="col">429</th></tr
                ></thead
              >
              <tbody
                >{#each [...route.hours].reverse() as row (row.at)}<tr
                    ><th scope="row">{time(row.at)}</th><td>{row.samples}</td><td
                      >{bound(row.p95, "ms")}</td
                    ><td>{row.errors}</td><td>{row.limited}</td></tr
                  >{/each}</tbody
              >
            </table>
          </div>
        </details>
      </div>
    {:else}<p class="empty">No hourly telemetry for this endpoint in the selected window.</p>{/if}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to scroll the table.) -->
    <div
      class="table-scroll"
      role="region"
      aria-label="API and D1 metrics by endpoint"
      tabindex="0"
    >
      <table>
        <thead
          ><tr
            ><th scope="col">Endpoint</th><th scope="col">2xx samples</th><th scope="col">p50</th
            ><th scope="col">p95</th><th scope="col">p95 body</th><th scope="col">5xx</th><th
              scope="col">429</th
            ><th scope="col">D1 queries / sample</th><th scope="col">Rows read / sample</th><th
              scope="col">Rows written / sample</th
            ></tr
          ></thead
        >
        <tbody
          >{#each data.routes as row (row.endpoint)}
            <tr class:picked={row.endpoint === selected}>
              <th scope="row"
                ><button
                  aria-pressed={row.endpoint === selected}
                  onclick={() => (selected = row.endpoint)}>{endpoints[row.endpoint]}</button
                ></th
              >
              <td>{number.format(row.samples)}</td><td>{bound(row.p50, "ms")}</td><td
                >{bound(row.p95, "ms")}</td
              >
              <td
                >{bound(row.bytes95, "B")}{row.endpoint === "home" && row.bytes95 !== null
                  ? " gzip"
                  : ""}</td
              >
              <td class:alert={row.errors > 0}>{row.errors}</td><td class:alert={row.limited > 0}
                >{row.limited}</td
              >
              {#each [row.queries, row.rowsRead, row.rowsWritten] as value, index (index)}<td
                  >{row.samples ? number.format(value / row.samples) : "—"}</td
                >{/each}
            </tr>
          {/each}</tbody
        >
      </table>
    </div>
    <p class="note">
      Percentiles are histogram bounds for successful requests. 5xx and 429 outcomes are counted for
      every monitored request. AI chat timing includes the full response stream and captures
      failures after HTTP 200.
    </p>
  </section>

  <section id="background" aria-labelledby="background-title">
    <div class="section-head">
      <div>
        <h2 id="background-title">Sync and background jobs</h2>
        <p>
          {number.format(data.integrity.checks)} daily totals checked · {number.format(
            data.integrity.repairs,
          )} repaired
        </p>
      </div>
      {#if jobFailures}<strong class="alert">{jobFailures} failed attempts</strong>{/if}
    </div>
    <dl>
      <div>
        <dt>Connections</dt>
        <dd>{data.gmail.connections}</dd>
      </div>
      <div>
        <dt>Importing</dt>
        <dd>{data.gmail.running}</dd>
      </div>
      <div>
        <dt>Sync errors</dt>
        <dd class:alert={data.gmail.errors > 0}>{data.gmail.errors}</dd>
      </div>
      <div>
        <dt>Reconnect required</dt>
        <dd class:alert={!!data.gmail.reconnect}>{data.gmail.reconnect ?? "—"}</dd>
      </div>
      <div>
        <dt>Last successful import</dt>
        <dd>{data.gmail.latest ? time(data.gmail.latest) + " WIB" : "—"}</dd>
      </div>
    </dl>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to scroll the table.) -->
    <div class="table-scroll" role="region" aria-label="Background job attempts" tabindex="0">
      <table>
        <thead
          ><tr
            ><th scope="col">Job</th><th scope="col">Completed attempts</th><th scope="col"
              >Failed attempts</th
            ><th scope="col">Last failure hour (WIB)</th></tr
          ></thead
        >
        <tbody
          >{#each data.background as row (row.job)}
            <tr
              ><th scope="row">{jobs[row.job]}</th><td>{number.format(row.completed)}</td><td
                class:alert={row.failed > 0}>{number.format(row.failed)}</td
              ><td>{row.lastFailure === null ? "—" : time(row.lastFailure)}</td></tr
            >
          {:else}<tr><td colspan="4">No background telemetry in this window.</td></tr>{/each}</tbody
        >
      </table>
    </div>
    <p class="note">
      Queue attempts include retries. Gmail connection errors can persist after a queue attempt
      completes. Staging maintenance runs when the app opens.
    </p>
  </section>

  <section id="ai" aria-labelledby="ai-title">
    <div class="section-head">
      <div>
        <h2 id="ai-title">AI usage and cost</h2>
        <p>Month to date · Asia/Jakarta</p>
      </div>
      {#if calls && daily.length}
        <label
          >Metric <select bind:value={aiMetric}>
            <option value="calls">Provider calls</option>
            <option value="cost" disabled={!priced}>Reported cost</option>
          </select></label
        >
      {/if}
    </div>
    {#if calls && daily.length}
      <div class="plot">
        <div class="axis">
          <h3>{aiMetric === "calls" ? "Provider calls by day" : "Reported cost by day"}</h3>
          <span>{aiMetric === "calls" ? aiMax : cost(aiMax, priced)}</span>
        </div>
        <div
          class="bars daily"
          aria-hidden="true"
          style:grid-template-columns={"repeat(" + daily.length + ",minmax(0,1fr))"}
        >
          {#each daily as point (point.day)}
            <div
              class="bin"
              title={point.day +
                " · " +
                (aiMetric === "calls"
                  ? point.calls + " calls · " + point.failed + " failed"
                  : cost(point.spend, point.priced) +
                    " · coverage " +
                    coverage(point.priced, point.calls))}
            >
              {#each point.rows as row (row.feature)}<i
                  data-feature={row.feature}
                  style:height={(100 * (aiMetric === "calls" ? row.calls : row.nanoUsd)) / aiMax +
                    "%"}
                ></i>{/each}
            </div>
          {/each}
        </div>
        <div class="axis">
          <span>{daily[0].day}</span><span>{daily[daily.length - 1].day}</span>
        </div>
        <ul class="legend">
          {#each aiFeatures as feature (feature)}<li>
              <i data-feature={feature}></i>{features[feature]}
            </li>{/each}
        </ul>
        <details>
          <summary>Daily data</summary>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to scroll the table.) -->
          <div class="table-scroll" role="region" aria-label="Daily AI usage" tabindex="0">
            <table>
              <thead
                ><tr
                  ><th scope="col">Day (WIB)</th><th scope="col">Calls</th><th scope="col"
                    >Failed</th
                  ><th scope="col">Reported cost</th><th scope="col">Cost coverage</th></tr
                ></thead
              >
              <tbody
                >{#each [...daily].reverse() as point (point.day)}<tr
                    ><th scope="row">{point.day}</th><td>{point.calls}</td><td>{point.failed}</td
                    ><td>{cost(point.spend, point.priced)}</td><td
                      >{coverage(point.priced, point.calls)}</td
                    ></tr
                  >{/each}</tbody
              >
            </table>
          </div>
        </details>
      </div>
    {/if}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users need to scroll the table.) -->
    <div class="table-scroll" role="region" aria-label="AI usage by feature" tabindex="0">
      <table>
        <thead
          ><tr
            ><th scope="col">Feature</th><th scope="col">Calls today</th><th scope="col"
              >Calls MTD</th
            ><th scope="col">Failed / unresolved</th><th scope="col">Reported cost</th><th
              scope="col">Cost coverage</th
            ><th scope="col">Input / output tokens</th><th scope="col">Cached tokens</th><th
              scope="col">Token coverage</th
            ></tr
          ></thead
        >
        <tbody
          >{#each data.usage as row (row.feature)}
            <tr
              ><th scope="row">{features[row.feature]}</th><td>{number.format(row.today ?? 0)}</td
              ><td>{number.format(row.calls)}</td>
              <td class:alert={row.failed > 0 || row.unsettled > 0}
                >{row.failed} / {row.unsettled}</td
              ><td>{cost(row.nanoUsd, row.priced)}</td><td>{coverage(row.priced, row.calls)}</td>
              <td
                >{row.measured
                  ? number.format(row.prompt) + " / " + number.format(row.completion)
                  : "—"}</td
              ><td
                >{row.cacheMeasured
                  ? number.format(row.cached) +
                    " (" +
                    coverage(row.cacheMeasured, row.calls) +
                    " calls)"
                  : "—"}</td
              ><td>{coverage(row.measured, row.calls)}</td></tr
            >
          {:else}<tr><td colspan="9">No AI calls recorded this month.</td></tr>{/each}</tbody
        >
      </table>
    </div>
    <p class="note">
      Call caps per owner. All AI {data.limits.daily} daily / {data.limits.monthly} monthly. Receipts
      {data.limits.receiptDaily} / {data.limits.receiptMonthly}.{data.limits.categoryDaily ===
      undefined
        ? ""
        : " Merchants " + data.limits.categoryDaily + " / " + data.limits.categoryMonthly + "."}
    </p>
  </section>

  <footer>
    <p>
      Cloudflare holds Worker logs, CPU, infrastructure errors, queue backlog, and platform billing.
    </p>
    <a class="action" href="https://dash.cloudflare.com/?to=/:account/workers-and-pages"
      >Cloudflare Workers ↗</a
    >
  </footer>
</main>

<style>
  main {
    --panel: var(--raised);
    --muted: var(--ink-2);
    --border: var(--rule);
    --signal: light-dark(#16796c, #69cbb9);
    --danger: var(--red);
    --merchant: light-dark(#a36825, #e1a561);
    --receipt: light-dark(#7969b7, #ad9ce9);
    width: min(100%, 1360px);
    margin-inline: auto;
    color: var(--ink);
    padding: max(24px, env(safe-area-inset-top)) clamp(14px, 4vw, 48px) 48px;
    font-variant-numeric: tabular-nums;
  }
  header,
  .section-head,
  .controls,
  .axis,
  footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 12px;
  }
  .home {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: var(--muted);
    font-size: 0.9rem;
    font-weight: 700;
  }
  h1 {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    font-size: clamp(1.9rem, 4vw, 2.75rem);
    font-weight: 760;
    letter-spacing: -0.05em;
  }
  h1 span {
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.035em;
    text-transform: uppercase;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 5px 8px;
  }
  h2 {
    font-size: clamp(1.25rem, 3vw, 1.65rem);
    font-weight: 740;
    letter-spacing: -0.035em;
  }
  h3 {
    font-size: 0.95rem;
    font-weight: 720;
  }
  p,
  small,
  dt,
  label,
  .axis {
    color: var(--muted);
    font-size: 0.84rem;
    line-height: 1.45;
  }
  nav {
    display: flex;
    gap: 2px;
    background: var(--press);
    border-radius: 10px;
    padding: 3px;
  }
  nav a,
  .action,
  select,
  summary {
    min-height: 44px;
    padding-inline: 12px;
    font-weight: 680;
    cursor: pointer;
    border-radius: 8px;
    touch-action: manipulation;
  }
  nav a,
  .action {
    display: inline-flex;
    align-items: center;
    font-size: 0.875rem;
  }
  nav a[aria-current] {
    background: var(--panel);
    box-shadow: 0 1px 4px var(--shadow);
  }
  .action,
  select {
    background: var(--panel);
    border: 1px solid var(--border);
  }
  select {
    margin-left: 4px;
    color: var(--ink);
    font-size: 1rem;
  }
  .overview {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-block: 22px;
  }
  .stat {
    display: grid;
    align-content: start;
    gap: 5px;
    background: var(--panel);
    border: 1px solid var(--border);
    padding: 14px;
    border-radius: 12px;
  }
  .stat span {
    font-weight: 690;
    font-size: 0.83rem;
  }
  .stat strong {
    font-size: clamp(1.3rem, 3vw, 1.9rem);
    font-weight: 750;
    overflow-wrap: anywhere;
    letter-spacing: -0.05em;
  }
  .alert {
    color: var(--danger);
    font-weight: 720;
  }
  section {
    margin-bottom: 22px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: clamp(12px, 2.4vw, 22px);
  }
  .section-head {
    margin-bottom: 14px;
  }
  .plot {
    background: var(--counter);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px;
    margin-bottom: 14px;
  }
  .bars {
    display: grid;
    gap: 1px;
    height: 108px;
    margin-top: 8px;
    border-bottom: 1px solid var(--border);
    background: repeating-linear-gradient(
      to top,
      transparent 0,
      transparent calc(25% - 1px),
      var(--border) calc(25% - 1px),
      var(--border) 25%
    );
  }
  .bin {
    display: flex;
    flex-direction: column-reverse;
    min-width: 0;
  }
  .bin i {
    display: block;
    background: var(--signal);
    width: 100%;
  }
  .outcomes i {
    background: var(--danger);
  }
  .daily {
    gap: 3px;
  }
  i[data-feature="ask"] {
    background: var(--signal);
  }
  i[data-feature="category"] {
    background: var(--merchant);
  }
  i[data-feature="receipt"] {
    background: var(--receipt);
  }
  .axis {
    margin-top: 5px;
    font-size: 0.75rem;
  }
  .axis h3 {
    color: var(--ink);
  }
  .legend {
    display: flex;
    gap: 7px 16px;
    flex-wrap: wrap;
    color: var(--muted);
    font-size: 0.8rem;
    margin-top: 8px;
  }
  .legend li {
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .legend i {
    width: 9px;
    height: 9px;
    border-radius: 2px;
  }
  summary {
    display: list-item;
    align-content: center;
    width: fit-content;
    color: var(--muted);
    padding-inline: 6px;
    font-size: 0.875rem;
  }
  .table-scroll {
    overflow-x: auto;
  }
  table {
    border-collapse: collapse;
    width: 100%;
    font-size: 0.84rem;
  }
  th,
  td {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    text-align: right;
  }
  th:first-child,
  td:first-child {
    text-align: left;
  }
  th {
    font-weight: 680;
  }
  thead th {
    font-size: 0.76rem;
    color: var(--muted);
  }
  .picked {
    background: var(--press);
  }
  button {
    min-height: 44px;
    touch-action: manipulation;
    cursor: pointer;
    text-align: left;
  }
  button[aria-pressed="true"] {
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  dl {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(124px, 1fr));
    gap: 12px;
    margin-bottom: 14px;
  }
  dd {
    font-weight: 700;
  }
  .empty {
    margin-block: 12px;
  }
  .note {
    margin-top: 10px;
  }
  footer {
    align-items: flex-start;
  }
  @media (max-width: 730px) {
    .overview {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .bars {
      height: 92px;
      gap: 0;
    }
  }
  @media (hover: hover) and (pointer: fine) {
    .stat:hover,
    .action:hover {
      border-color: var(--muted);
    }
    button:hover {
      text-decoration: underline;
    }
  }
</style>
