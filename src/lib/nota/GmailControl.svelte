<script lang="ts">
  import { page } from "$app/state";
  import { emailSources, type EmailSourceId, type GmailSettings } from "../../../domain/gmail";
  import { ago, getNota } from "./context";
  import Slip from "./Slip.svelte";
  import SlipHead from "./SlipHead.svelte";
  import styles from "../../../app/nota/nota.module.css";

  const sourceLabels: Record<EmailSourceId, string> = {
    bca: "BCA",
    klikbca: "Kartu debit KlikBCA",
    grab: "Perjalanan & tip Grab",
    apple: "Struk Apple yang kamu teruskan dari Gmail ini",
  };
  const safeError = "Permintaan Gmail belum selesai. Coba lagi atau sambungkan ulang Gmail.";
  const nota = getNota();
  let { live } = $derived(nota);
  let params = $derived((page.shallow?.url ?? page.url).searchParams);
  let sources = $state<EmailSourceId[]>([]);
  let days = $state<GmailSettings["days"]>(30);
  let busy = $state(false);
  let notice = $state<string | null>(null);
  let error = $state(false);
  let gmail = $derived(live.gmail);
  let connection = $derived(gmail?.status?.connection);
  const perform = async (action: () => Promise<unknown>, message: string) => {
    if (busy) return;
    busy = true;
    error = false;
    notice = null;
    try {
      const result = await action();
      notice = typeof result === "string" ? result : message;
    } catch {
      error = true;
    } finally {
      busy = false;
    }
  };
  const connect = () =>
    perform(async () => {
      if (!gmail) return;
      const result = await gmail.connect({ sources, days });
      const url = new URL(result.url);
      if (
        url.origin !== "https://accounts.google.com" ||
        url.pathname !== "/o/oauth2/v2/auth" ||
        url.username ||
        url.password
      )
        throw new Error("Invalid consent URL.");
      window.location.assign(url.href);
    }, "Membuka izin Google…");
</script>

{#if gmail}
  <Slip>
    <SlipHead title="Gmail" meta={connection ? "tersambung" : undefined} />
    <div class={styles.privacy}>
      <p>
        Google memberi izin baca seluruh kotak surat. Fud membatasi pengambilan pada sumber dengan
        pengirim dan subjek persis di bawah. Filter Fud tidak mempersempit izin Google.
      </p>
      <p>
        Isi email dibuang setelah diproses, tidak disimpan. Fud tidak mengunduh lampiran. Data
        transaksi, termasuk lokasi jemput dan tujuan Grab, tetap tersimpan setelah Gmail diputus.
      </p>
    </div>

    {#if params.get("gmail") === "error"}
      <p class={styles.empty} role="alert">
        {safeError}
      </p>
    {/if}

    {#if params.get("gmail") === "connected"}
      <p class={styles.empty} role="status">Gmail tersambung. Impor pertama berjalan di server.</p>
    {/if}

    {#if gmail.status === undefined}
      <p class={styles.empty} role="status">Memeriksa Gmail…</p>
    {:else if gmail.status === null}
      <p class={styles.empty} role="alert">
        Gmail belum dapat diperiksa. Pilih Muat ulang untuk mencoba lagi.
      </p>
    {:else if !gmail.status.configured && !connection}
      <p class={styles.empty}>Koneksi Gmail belum tersedia. Coba muat ulang nanti.</p>
    {:else if connection}
      <p class={styles.empty}>
        <strong class={styles.wrap}>{connection.emailAddress}</strong>
        <br />
        {emailSources
          .filter(({ id }) => connection.sources.includes(id))
          .map(({ id }) => sourceLabels[id])
          .join(" · ")}
        <br />
        Riwayat awal: {connection.days} hari.
      </p>
      <details class={styles.empty}>
        <summary>Pengirim dan subjek terpilih</summary>

        {#each emailSources.filter( ({ id }) => connection.sources.includes(id) ) as source (source.id)}
          <p class={styles.wrap}>
            {source.sender ?? "Dikirim oleh alamat Gmail yang tersambung"}
            <br />
            {source.subjects.join(" · ")}
          </p>
        {/each}
      </details>
      <p class={styles.empty} role="status">
        {connection.status === "importing"
          ? "Impor mengantre atau sedang berjalan."
          : connection.status === "error"
            ? "Impor terhenti. Pilih Impor sekarang, atau putuskan lalu sambungkan ulang Gmail."
            : "Tersambung untuk impor berikutnya."}

        {#if connection.lastImportedAt !== null}
          Impor terakhir {ago(live.now, connection.lastImportedAt)}.
        {/if}
      </p>
      <p class={styles.rule}>
        Impor berjalan di server; tab ini boleh ditutup. Pilih Muat ulang untuk melihat hasil baru.
      </p>
      <div class={styles.decisionActions}>
        <button
          class={styles.button}
          disabled={busy || connection.status === "importing"}
          onclick={() =>
            void perform(
              gmail.import,
              "Impor masuk antrean. Pilih Muat ulang untuk melihat hasil.",
            )}
        >
          Impor sekarang
        </button>
        <button
          class={styles.button}
          data-quiet=""
          disabled={busy}
          onclick={() =>
            void perform(async () => {
              const result = await gmail.disconnect();
              return result.revoked
                ? "Gmail diputus. Catatan keuanganmu tetap tersimpan."
                : "Fud menghentikan impor. Hapus juga akses Gmail Fud di pengaturan Akun Google. Catatan keuanganmu tetap tersimpan.";
            }, "Gmail diputus.")}
        >
          Putuskan Gmail
        </button>
      </div>
    {:else}
      <form
        onsubmit={(event) => {
          event.preventDefault();
          void connect();
        }}
      >
        <fieldset class={styles.gmailSources} disabled={busy}>
          <legend>Sumber struk</legend>

          {#each emailSources as source (source.id)}
            <label class={styles.gmailSource}>
              <input
                type="checkbox"
                checked={sources.includes(source.id)}
                onchange={(event) => {
                  sources = event.currentTarget.checked
                    ? [...sources, source.id]
                    : sources.filter((id) => id !== source.id);
                }}
              />
              <span>
                {sourceLabels[source.id]}
                <small>{source.sender ?? "Dikirim oleh alamat Gmail yang tersambung"}</small>
                <small>Subjek persis: {source.subjects.join(" · ")}</small>
              </span>
            </label>
          {/each}
        </fieldset>
        <fieldset class={styles.gmailSources} disabled={busy}>
          <legend>Riwayat awal</legend>
          <div class={styles.decisionActions}>
            {#each [30, 90, 365] as const as value (value)}
              <label class={styles.gmailWindow}>
                <input
                  type="radio"
                  name="gmail-days"
                  {value}
                  checked={days === value}
                  onchange={() => (days = value)}
                />
                {value} hari
              </label>
            {/each}
          </div>
        </fieldset>
        <p class={styles.empty}>Struk baru yang cocok akan diimpor sampai Gmail diputus.</p>
        <button class={styles.button} type="submit" disabled={busy || sources.length === 0}>
          Sambungkan Gmail
        </button>
      </form>
    {/if}

    {#if notice}
      <p class={styles.empty} role="status">
        {notice}
      </p>
    {/if}

    {#if error}
      <p class={styles.empty} role="alert">
        {safeError}
      </p>
    {/if}
  </Slip>
{/if}
