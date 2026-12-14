<script lang="ts">
  import { resolve } from "$app/paths";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();
  const names = {
    home: "Beranda",
    changes: "Tanpa perubahan",
    dashboard: "Laporan",
    gmail: "Status Gmail",
    history: "Pencarian",
  };
  const features = { ask: "Tanya Fud", category: "Jenis usaha", receipt: "Struk" };
  const format = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 1 });
  const time = new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  });
  function bound(value: number | null, unit: string) {
    return value === null
      ? "—"
      : (value < 0 ? "> " : "≤ ") + format.format(Math.abs(value)) + " " + unit;
  }
  const home = $derived(data.routes.find((row) => row.endpoint === "home"));
  const total = $derived(data.usage.reduce((sum, row) => sum + row.calls, 0));
  const unknown = $derived(data.usage.reduce((sum, row) => sum + row.calls - row.measured, 0));
  const failures = $derived(data.routes.reduce((sum, row) => sum + row.errors, 0));
  const lag = $derived(
    data.gmail.oldest === null
      ? null
      : Math.max(0, Math.floor((data.now - data.gmail.oldest) / 60000)),
  );
  let selected = $state<PageData["routes"][number]["endpoint"]>("home");
  const route = $derived(data.routes.find((row) => row.endpoint === selected));
</script>

<svelte:head
  ><title>Fud Operations</title><meta name="robots" content="noindex,nofollow" /></svelte:head
>
<main>
  <header>
    <h1><a href={resolve("/[[screen=screen]]", {})}>fud</a> Operations</h1>
    <a class="refresh" data-sveltekit-reload href={resolve("/operations")}>Muat ulang</a>
  </header>
  <p>{time.format(data.since)} – {time.format(data.now)} WIB</p>
  <section aria-label="Kinerja Beranda">
    <div class="hero">
      <div>
        <h2>Beranda · p95 Worker</h2>
        <strong class:bad={home?.p95 && (home.p95 < 0 || home.p95 >= 100)}
          >{bound(home?.p95 ?? null, "ms")}</strong
        >
        <p>Target &lt; 100 ms</p>
      </div>
      <div>
        <h2>JSON gzip · p95</h2>
        <strong class:bad={home?.bytes95 && (home.bytes95 < 0 || home.bytes95 > 2048)}
          >{bound(home?.bytes95 ?? null, "B")}</strong
        >
        <p>Target ≤ 2.048 B</p>
      </div>
      <div>
        <h2>Galat API · 5xx</h2>
        <strong class:bad={failures > 0}>{failures}</strong>
        <p>Semua rute terukur</p>
      </div>
    </div>
    <h2>Permintaan berhasil</h2>
    <p>Sampel 1 dari {data.every} · durasi di Worker API</p>
    <div class="picker">
      {#each data.routes as row (row.endpoint)}
        <button aria-pressed={selected === row.endpoint} onclick={() => (selected = row.endpoint)}
          >{names[row.endpoint]}</button
        >
      {/each}
    </div>
    {#if route}
      {#if route.samples}
        <dl>
          <div>
            <dt>Sampel</dt>
            <dd>{format.format(route.samples)}</dd>
          </div>
          <div>
            <dt>p50</dt>
            <dd>{bound(route.p50, "ms")}</dd>
          </div>
          <div>
            <dt>p95</dt>
            <dd>{bound(route.p95, "ms")}</dd>
          </div>
          <div>
            <dt>p95 {selected === "home" ? "gzip" : "JSON"}</dt>
            <dd>{bound(route.bytes95, "B")}</dd>
          </div>
          <div>
            <dt>Query / respons</dt>
            <dd>{format.format(route.queries / route.samples)}</dd>
          </div>
          <div>
            <dt>Baris dibaca / respons</dt>
            <dd>{format.format(route.rowsRead / route.samples)}</dd>
          </div>
          <div>
            <dt>Baris ditulis / respons</dt>
            <dd>{format.format(route.rowsWritten / route.samples)}</dd>
          </div>
          <div>
            <dt>Galat 5xx</dt>
            <dd class:bad={route.errors > 0}>{route.errors}</dd>
          </div>
        </dl>
      {:else}<p class="message">Belum ada sampel berhasil · {route.errors} galat 5xx</p>{/if}
    {/if}
  </section>
  <section>
    <h2>Ringkasan harian</h2>
    <p class:bad={data.integrity.repairs > 0}>
      {data.integrity.checks} hari diperiksa · {data.integrity.repairs} perbaikan
    </p>
  </section>
  <section>
    <h2>Sinkronisasi Gmail</h2>
    <dl>
      <div>
        <dt>Koneksi</dt>
        <dd>{data.gmail.connections}</dd>
      </div>
      <div>
        <dt>Berjalan</dt>
        <dd>{data.gmail.running}</dd>
      </div>
      <div>
        <dt>Galat</dt>
        <dd class:bad={data.gmail.errors > 0}>{data.gmail.errors}</dd>
      </div>
      <div>
        <dt>Tertinggal &gt; 75 menit</dt>
        <dd class:bad={data.gmail.late > 0}>{data.gmail.late}</dd>
      </div>
    </dl>
    {#if lag !== null}<p>Jeda terlama {format.format(lag)} menit</p>{/if}
  </section>
  <section>
    <h2>AI · bulan ini</h2>
    <p>
      Batas per pengguna {format.format(data.limits.daily)} panggilan sehari · {format.format(
        data.limits.monthly,
      )} sebulan
    </p>
    <p>
      Termasuk struk · maksimal {data.limits.receiptDaily} sehari dan {data.limits.receiptMonthly} sebulan
    </p>
    {#if data.limits.categoryDaily !== undefined}<p>
        Jenis usaha · maksimal {data.limits.categoryDaily} sehari dan {data.limits.categoryMonthly} sebulan
      </p>{/if}
    {#each data.usage as item (item.feature)}
      <article>
        <h3>
          {features[item.feature]} <span>{item.today ?? 0} hari ini · {item.calls} bulan ini</span>
        </h3>
        <dl>
          <div>
            <dt>Biaya tercatat ({item.priced ?? 0}/{item.calls})</dt>
            <dd>
              {item.priced && item.nanoUsd !== undefined
                ? "US$" + (item.nanoUsd / 1e9).toFixed(6)
                : "—"}
            </dd>
          </div>
          <div>
            <dt>Token masuk</dt>
            <dd>{item.measured ? format.format(item.prompt) : "—"}</dd>
          </div>
          <div>
            <dt>Token keluar</dt>
            <dd>{item.measured ? format.format(item.completion) : "—"}</dd>
          </div>
          <div>
            <dt>Cache ({item.cacheMeasured}/{item.calls})</dt>
            <dd>{item.cacheMeasured ? format.format(item.cached) : "—"}</dd>
          </div>
          <div>
            <dt>Gagal / belum selesai</dt>
            <dd class:bad={item.failed > 0}>{item.failed} / {item.unsettled}</dd>
          </div>
        </dl>
      </article>
    {:else}<p class="message">Belum ada panggilan bulan ini.</p>{/each}
    {#if unknown}<p class="bad">
        Jumlah token belum diketahui untuk {unknown} dari {total} panggilan.
      </p>{/if}
  </section>
</main>

<style>
  main {
    width: min(100%, 960px);
    margin: auto;
    padding: clamp(18px, 4vw, 44px) 5% 64px;
    font-variant-numeric: tabular-nums;
  }
  header,
  h3,
  .picker {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    justify-content: space-between;
  }
  h1 {
    font-size: clamp(21px, 3vw, 28px);
    font-weight: 650;
    letter-spacing: -0.04em;
  }
  h1 a {
    font-size: 1.2em;
    font-weight: 820;
    letter-spacing: -0.07em;
    margin-right: 0.25em;
  }
  p,
  dt,
  span {
    color: var(--ink-2);
    font-size: 14px;
    font-weight: 500;
    line-height: 1.6;
  }
  button,
  .refresh {
    font-weight: 650;
    cursor: pointer;
    padding: 10px 15px;
    min-height: 44px;
    border-radius: 24px;
    font-size: 14px;
    background: var(--press);
  }
  button[aria-pressed="true"] {
    background: var(--ink);
    color: var(--paper);
  }
  .picker {
    justify-content: start;
    margin: 20px 0;
    gap: 6px;
  }
  h2 {
    font-size: 22px;
    letter-spacing: -0.04em;
    font-weight: 730;
    margin-bottom: 5px;
  }
  .hero,
  dl {
    display: grid;
    gap: 24px 16px;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    margin: 22px 0;
  }
  .hero {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    background: var(--daily);
    border-radius: 26px;
    padding: clamp(18px, 3vw, 32px);
    margin: 24px 0 32px;
  }
  .hero h2 {
    font-size: 15px;
    font-weight: 630;
    letter-spacing: -0.01em;
  }
  strong {
    display: block;
    font-size: clamp(26px, 3.4vw, 39px);
    letter-spacing: -0.045em;
    font-weight: 760;
    overflow-wrap: anywhere;
  }
  .bad {
    color: var(--red);
  }
  dd {
    font-size: 19px;
    font-weight: 690;
    letter-spacing: -0.03em;
  }
  section + section {
    border-top: 1px solid var(--rule);
    margin-top: 30px;
    padding-top: 25px;
  }
  .message {
    background: var(--press);
    padding: 16px;
    border-radius: 16px;
    margin: 16px 0;
  }
  h3 {
    margin-top: 24px;
    font-weight: 700;
  }
  article {
    padding: 1px 18px;
    background: var(--raised);
    border-radius: 18px;
    margin: 12px 0;
  }
  @media (max-width: 700px) {
    dl,
    .hero {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .hero > div:first-child {
      grid-column: 1/-1;
    }
    .hero > div:first-child strong {
      font-size: 42px;
    }
    .hero h2 {
      font-size: 13px;
    }
    dt {
      font-size: 13px;
    }
    .refresh {
      padding-inline: 10px;
    }
  }
</style>
