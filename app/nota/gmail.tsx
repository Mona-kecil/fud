"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { emailSources, type EmailSourceId, type GmailSettings } from "../../domain/gmail";
import { ago, useNota } from "./context";
import { Slip, SlipHead } from "./paper";
import styles from "./nota.module.css";

const sourceLabels: Record<EmailSourceId, string> = {
  bca: "BCA",
  klikbca: "Kartu debit KlikBCA",
  grab: "Perjalanan & tip Grab",
  apple: "Struk Apple yang kamu teruskan dari Gmail ini",
};

const safeError = "Permintaan Gmail belum selesai. Coba lagi atau sambungkan ulang Gmail.";

export function GmailControl() {
  const { live } = useNota();
  const params = useSearchParams();
  const [sources, setSources] = useState<EmailSourceId[]>([]);
  const [days, setDays] = useState<GmailSettings["days"]>(30);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const gmail = live.gmail;
  if (!gmail) return null;
  const connection = gmail.status?.connection;

  const perform = async (action: () => Promise<unknown>, message: string) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    setNotice(null);
    try {
      const result = await action();
      setNotice(typeof result === "string" ? result : message);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const connect = () =>
    perform(async () => {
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

  return (
    <Slip>
      <SlipHead title="Gmail" meta={connection ? "tersambung" : undefined} />
      <div className={styles.privacy}>
        <p>
          Google memberi izin baca seluruh kotak surat. Fud membatasi pengambilan pada sumber dengan
          pengirim dan subjek persis di bawah. Filter Fud tidak mempersempit izin Google.
        </p>
        <p>
          Isi email dibuang setelah diproses, tidak disimpan. Fud tidak mengunduh lampiran. Data
          transaksi, termasuk lokasi jemput dan tujuan Grab, tetap tersimpan setelah Gmail diputus.
        </p>
      </div>
      {params.get("gmail") === "error" && (
        <p className={styles.empty} role="alert">
          {safeError}
        </p>
      )}
      {params.get("gmail") === "connected" && (
        <p className={styles.empty} role="status">
          Gmail tersambung. Impor pertama berjalan di server.
        </p>
      )}
      {gmail.status === undefined ? (
        <p className={styles.empty} role="status">
          Memeriksa Gmail…
        </p>
      ) : gmail.status === null ? (
        <p className={styles.empty} role="alert">
          Gmail belum dapat diperiksa. Pilih Muat ulang untuk mencoba lagi.
        </p>
      ) : !gmail.status.configured && !connection ? (
        <p className={styles.empty}>Koneksi Gmail belum tersedia. Coba muat ulang nanti.</p>
      ) : connection ? (
        <>
          <p className={styles.empty}>
            <strong className={styles.wrap}>{connection.emailAddress}</strong>
            <br />
            {emailSources
              .filter(({ id }) => connection.sources.includes(id))
              .map(({ id }) => sourceLabels[id])
              .join(" · ")}
            <br />
            Riwayat awal: {connection.days} hari.
          </p>
          <details className={styles.empty}>
            <summary>Pengirim dan subjek terpilih</summary>
            {emailSources
              .filter(({ id }) => connection.sources.includes(id))
              .map((source) => (
                <p key={source.id} className={styles.wrap}>
                  {source.sender ?? "Dikirim oleh alamat Gmail yang tersambung"}
                  <br />
                  {source.subjects.join(" · ")}
                </p>
              ))}
          </details>
          <p className={styles.empty} role="status">
            {connection.status === "importing"
              ? "Impor mengantre atau sedang berjalan."
              : connection.status === "error"
                ? "Impor terhenti. Pilih Impor sekarang, atau putuskan lalu sambungkan ulang Gmail."
                : "Tersambung untuk impor berikutnya."}
            {connection.lastImportedAt !== null && (
              <> Impor terakhir {ago(live.now, connection.lastImportedAt)}.</>
            )}
          </p>
          <p className={styles.rule}>
            Impor berjalan di server; tab ini boleh ditutup. Pilih Muat ulang untuk melihat hasil
            baru.
          </p>
          <div className={styles.decisionActions}>
            <button
              className={styles.button}
              disabled={busy || connection.status === "importing"}
              onClick={() =>
                void perform(
                  gmail.import,
                  "Impor masuk antrean. Pilih Muat ulang untuk melihat hasil.",
                )
              }
            >
              Impor sekarang
            </button>
            <button
              className={styles.button}
              data-quiet=""
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  const result = await gmail.disconnect();
                  return result.revoked
                    ? "Gmail diputus. Catatan keuanganmu tetap tersimpan."
                    : "Fud menghentikan impor. Hapus juga akses Gmail Fud di pengaturan Akun Google. Catatan keuanganmu tetap tersimpan.";
                }, "Gmail diputus.")
              }
            >
              Putuskan Gmail
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <fieldset className={styles.gmailSources} disabled={busy}>
            <legend>Sumber struk</legend>
            {emailSources.map((source) => (
              <label key={source.id} className={styles.gmailSource}>
                <input
                  type="checkbox"
                  checked={sources.includes(source.id)}
                  onChange={(event) =>
                    setSources((current) =>
                      event.target.checked
                        ? [...current, source.id]
                        : current.filter((id) => id !== source.id),
                    )
                  }
                />
                <span>
                  {sourceLabels[source.id]}
                  <small>{source.sender ?? "Dikirim oleh alamat Gmail yang tersambung"}</small>
                  <small>Subjek persis: {source.subjects.join(" · ")}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset className={styles.gmailSources} disabled={busy}>
            <legend>Riwayat awal</legend>
            <div className={styles.decisionActions}>
              {([30, 90, 365] as const).map((value) => (
                <label key={value} className={styles.gmailWindow}>
                  <input
                    type="radio"
                    name="gmail-days"
                    value={value}
                    checked={days === value}
                    onChange={() => setDays(value)}
                  />
                  {value} hari
                </label>
              ))}
            </div>
          </fieldset>
          <p className={styles.empty}>Struk baru yang cocok akan diimpor sampai Gmail diputus.</p>
          <button className={styles.button} type="submit" disabled={busy || sources.length === 0}>
            Sambungkan Gmail
          </button>
        </form>
      )}
      {notice && (
        <p className={styles.empty} role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className={styles.empty} role="alert">
          {safeError}
        </p>
      )}
    </Slip>
  );
}
