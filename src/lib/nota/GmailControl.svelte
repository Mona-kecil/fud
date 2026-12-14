<script lang="ts">
  import { page } from "$app/state";
  import { allSourceIds, emailSources, type EmailSourceId } from "../../../domain/gmail";
  import { ago, getNota } from "./context";
  import Slip from "./Slip.svelte";

  import styles from "../../../app/nota/nota.module.css";

  let { beforeConnect }: { beforeConnect?: () => Promise<void> } = $props();
  const sourceLabels: Record<EmailSourceId, string> = {
    receipts: "Struk dari pengirim lain",
    bca: "BCA",
    klikbca: "Kartu debit KlikBCA",
    grab: "Perjalanan & tip Grab",
    apple: "Struk Apple yang kamu teruskan dari Gmail ini",
  };
  const safeError = "Permintaan Gmail belum selesai. Coba lagi atau sambungkan ulang Gmail.";
  const nota = getNota();
  let { live } = $derived(nota);
  let params = $derived((page.shallow?.url ?? page.url).searchParams);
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
      if (!gmail?.status?.configured || connection?.sources.includes("receipts")) return;
      await beforeConnect?.();
      const result = await gmail.connect({ sources: allSourceIds, days: 30 });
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
    {#if params.get("gmail") === "error"}
      <p class={styles.empty} role="alert">{safeError}</p>
    {/if}
    {#if gmail.status === undefined}
      <p role="status">Memeriksa Gmail…</p>
    {:else if gmail.status === null}
      <p role="alert">Gmail belum dapat diperiksa. Pilih Muat ulang untuk mencoba lagi.</p>
    {:else if !gmail.status.configured && !connection}
      <p>Koneksi Gmail belum tersedia. Coba muat ulang nanti.</p>
    {:else if connection}
      <h2 class={styles.slipTitle}>Gmail</h2>
      <p class={styles.wrap}>{connection.emailAddress}</p>
      <p class={styles.empty} role="status">
        {connection.status === "importing"
          ? "Mencari pembayaran…"
          : connection.status === "error"
            ? "Pembayaran baru belum terbaca. Coba lagi atau sambungkan ulang Gmail."
            : connection.lastImportedAt !== null
              ? "Diperbarui " + ago(live.now, connection.lastImportedAt) + "."
              : "Gmail tersambung."}
      </p>
      {#if !connection.sources.includes("receipts")}
        <p>
          Sambungkan ulang agar Fud bisa membaca email transaksi dari pengirim lain selama 30 hari
          terakhir dan seterusnya. Catatan lama tetap ada.
        </p>
        <details><summary>Akses baru</summary>{@render disclosure(allSourceIds)}</details>
        <button class={styles.button} disabled={busy} onclick={connect}
          >Perluas pencarian Gmail</button
        >
      {/if}
      {#if connection.receiptAi}
        {@const ai = connection.receiptAi}
        <details>
          <summary
            >Kenali struk dengan AI{ai.enabled
              ? ai.available
                ? " · Aktif"
                : " · Dijeda"
              : ""}</summary
          >
          <p>
            Untuk format yang belum dikenali, Fud mengirim susunan label dan posisi data ke DeepSeek
            melalui Sumopod. Nama, nominal, nomor rekening, dan isi email lengkap tetap di Fud.
          </p>
          <p>
            Fud memeriksa ulang riwayat Gmail yang kamu izinkan dan struk baru. Hasil yang lolos
            pemeriksaan langsung masuk ke catatan. Matikan kapan saja untuk menghapus pola yang
            dipelajari dan menghentikan pengiriman berikutnya.
          </p>
          <button
            type="button"
            class={styles.chip}
            disabled={busy}
            onclick={() =>
              void perform(
                () => gmail.setReceiptAi(ai.revision, !ai.enabled),
                ai.enabled
                  ? "Izin AI dicabut. Catatan tetap tersimpan."
                  : "Izin AI aktif. Fud memeriksa ulang struk.",
              )}>{ai.enabled ? "Matikan AI untuk struk" : "Izinkan dan periksa ulang"}</button
          >
        </details>
      {/if}
      {#if live.unreadReceipts}
        <p class={styles.empty}>
          {live.unreadReceipts} struk terbaru belum terbaca. Total bisa kurang lengkap.
        </p>
      {/if}
      {#if connection.status === "error" || (live.unreadReceipts && connection.status === "idle")}
        <button
          class={styles.button}
          disabled={busy}
          onclick={() => void perform(gmail.import, "Mencari pembayaran…")}>Coba lagi</button
        >
      {/if}
      <details>
        <summary>Akses dan privasi</summary>
        <p>Riwayat awal {connection.days} hari.</p>
        {@render disclosure(connection.sources)}
        <button
          class={styles.chip}
          disabled={busy}
          onclick={() =>
            void perform(async () => {
              const result = await gmail.disconnect();
              return result.revoked
                ? "Gmail diputus. Catatan keuanganmu tetap tersimpan."
                : "Fud menghentikan impor. Hapus juga akses Gmail Fud di pengaturan Akun Google. Catatan keuanganmu tetap tersimpan.";
            }, "Gmail diputus.")}>Putuskan Gmail</button
        >
      </details>
    {:else}
      <form
        onsubmit={(event) => {
          event.preventDefault();
          void connect();
        }}
      >
        <p>
          Fud mencari email transaksi dari semua pengirim, mulai 30 hari terakhir hingga akses
          diputus.
        </p>
        {@render disclosure(allSourceIds)}
        <button class={styles.button} type="submit" disabled={busy}
          >{busy ? "Membuka Google…" : "Sambungkan Gmail"}</button
        >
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

{#snippet disclosure(sources: EmailSourceId[])}
  <div class={styles.privacy}>
    <p>
      Google memberi izin baca seluruh kotak surat.
      {#if sources.includes("receipts")}Fud memeriksa isi email jika subjeknya menandakan transaksi
        dan domain pengirim lolos pemeriksaan Gmail. Fud juga membaca struk khusus yang tercantum di
        bawah.{:else}Fud hanya mengambil isi email yang cocok dengan pengirim dan subjek yang
        didukung.{/if}
      Filter ini tidak membatasi izin Google.
    </p>
    <p>
      Isi email dibuang setelah diproses, tidak disimpan. Fud tidak mengunduh lampiran. Data
      transaksi, termasuk lokasi jemput dan tujuan Grab, tetap tersimpan setelah Gmail diputus.
    </p>
    <details>
      <summary>Pengirim dan subjek</summary>
      {#if sources.includes("receipts")}
        <p>
          <strong>{sourceLabels.receipts}</strong><br />Subjek seperti “Pembayaran berhasil”,
          “Transfer masuk”, “Your receipt” atau “Refund”. Fud memeriksa bukti transaksi di isi email
          tanpa mengirim email lengkap ke AI. Bantuan AI untuk mengenali format perlu izin terpisah.
        </p>
      {/if}
      {#each emailSources.filter(({ id }) => sources.includes(id)) as source (source.id)}
        <p class={styles.wrap}>
          <strong>{sourceLabels[source.id]}</strong><br />
          {source.sender ?? "Alamat Gmail yang tersambung"}<br />{source.subjects.join(" · ")}
        </p>
      {/each}
    </details>
  </div>
{/snippet}

<style>
  summary {
    cursor: pointer;
    display: list-item;
    padding-block: 12px;
    min-height: 44px;
    font-size: 14px;
    font-weight: 650;
  }
  p {
    line-height: 1.55;
  }
  form {
    display: grid;
    gap: 12px;
    justify-items: start;
  }
</style>
