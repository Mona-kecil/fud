"use client";

import { useEffect, useState } from "react";
import { aiSettings, type AiSettings, type AiGrant } from "../../domain/ai";
import { read } from "../data";
import { groupLabel } from "./context";
import styles from "./nota.module.css";

export function AiControl() {
  const [data, setData] = useState<AiSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    read<unknown>("ai")
      .then((result) => {
        if (active) {
          setData(aiSettings.parse(result));
          setError(null);
        }
      })
      .catch(() => {
        if (active) setError("Akses AI belum termuat. Coba muat ulang.");
      });
    return () => {
      active = false;
    };
  }, [reload]);

  async function save(path: string, body: object) {
    setBusy(true);
    setError(null);
    let saved = false;
    try {
      const response = await fetch(`/api/fud/ai/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        setError(
          response.status === 409
            ? "Kategori sudah berubah. Muat ulang sebelum membatalkan perubahan."
            : "Perubahan belum tersimpan. Coba lagi.",
        );
        return;
      }
      saved = true;
      setData(aiSettings.parse(await read<unknown>("ai")));
    } catch {
      setError(
        saved
          ? "Perubahan tersimpan, tetapi tampilan belum diperbarui. Muat ulang akses AI."
          : "Permintaan belum selesai. Muat ulang sebelum mencoba lagi.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.settingsSection}>
      <h2 className={styles.slipTitle}>Akses AI</h2>
      {data?.mcpUrl && (
        <>
          <p className={styles.rule}>
            Tambahkan alamat ini sebagai koneksi MCP di aplikasi AI milikmu. Data yang dibaca akan
            dibagikan ke aplikasi AI tersebut.
          </p>
          <p className={styles.aiUrl}>
            <code>{data.mcpUrl}</code>
          </p>
        </>
      )}
      {!data && !error && <p role="status">Memuat akses AI…</p>}
      {data && !data.mcpUrl && <p className={styles.rule}>Koneksi AI belum dikonfigurasi.</p>}
      {data?.mcpUrl && data.grants.length === 0 && (
        <p className={styles.rule}>Belum ada koneksi AI.</p>
      )}
      {data && data.grants.length > 0 && (
        <p className={styles.rule}>
          Izin ubah kategori mencakup transaksi lama dan baru Payee. Persetujuan tiap tindakan
          mengikuti pengaturan aplikasi AI.
        </p>
      )}
      {data?.grants.map((grant, index) => (
        <fieldset key={grant.consentId} disabled={busy} className={styles.preferenceField}>
          <legend>Koneksi AI {index + 1}</legend>
          <details className={styles.aiDetails}>
            <summary>Detail koneksi</summary>
            <code>{grant.clientId}</code>
            <p>{new Date(grant.createdAt).toLocaleString("id-ID")}</p>
          </details>
          <label className={styles.aiAccess}>
            <span>Izin akses</span>
            <select
              value={grant.access}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "read" || value === "write" || value === "revoked")
                  void save("access", {
                    consentId: grant.consentId,
                    access: value satisfies AiGrant["access"],
                  });
              }}
            >
              <option value="read">Baca data</option>
              <option value="write">Baca & ubah kategori</option>
              <option value="revoked">Putuskan akses</option>
            </select>
          </label>
        </fieldset>
      ))}
      {data && data.batches.length > 0 && (
        <>
          <h3 className={styles.slipTitle}>Riwayat kategori</h3>
          {data.batches.map((batch) => (
            <details key={batch.id} className={styles.aiDetails}>
              <summary>
                {batch.changes.length} kategori ·{" "}
                {new Date(batch.createdAt).toLocaleDateString("id-ID")}
                {batch.consentId ? " · AI" : " · Fud"}
              </summary>
              <ul>
                {batch.changes.map((change) => (
                  <li key={change.payeeKey}>
                    {change.payeeKey}: {groupLabel(change.from)} → {groupLabel(change.to)}
                  </li>
                ))}
              </ul>
              <button
                className={styles.button}
                data-quiet=""
                disabled={busy}
                onClick={() => void save("undo", { id: batch.id })}
              >
                Batalkan perubahan
              </button>
            </details>
          ))}
        </>
      )}
      {error && (
        <p role="alert" className={styles.failure}>
          {error}
        </p>
      )}
      <button
        className={styles.button}
        data-quiet=""
        disabled={busy}
        onClick={() => setReload((value) => value + 1)}
      >
        Muat ulang akses AI
      </button>
    </section>
  );
}
