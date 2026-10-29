"use client";

import Image from "next/image";
import { toast } from "sonner";
import { useState } from "react";
import { groups, type GroupId } from "../../domain/groups";
import { readPreferencesInput, type OwnerPreferences } from "../../domain/preferences";
import { PushControl } from "../push-control";
import { signOut } from "../snapshot";
import { groupLabel, useNota } from "./context";
import { GmailControl } from "./gmail";
import { BigPaymentHelp } from "./paper";
import { AiControl } from "./ai";
import styles from "./nota.module.css";

function PreferencesForm({
  preferences,
  onboarding,
  onSaved,
}: {
  preferences: OwnerPreferences;
  onboarding: boolean;
  onSaved: () => void;
}) {
  const { live } = useNota();
  const [selected, setSelected] = useState<GroupId[]>(preferences.groups);
  const [amount, setAmount] = useState(() =>
    (preferences.bigThresholdMinor / 100).toLocaleString("id-ID", { maximumFractionDigits: 2 }),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const validAmount = /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(amount);
  const [rupiah, fraction = ""] = amount.replaceAll(".", "").split(",");
  const minor = validAmount ? Number(rupiah) * 100 + Number(fraction.padEnd(2, "0")) : NaN;

  return (
    <form
      className={styles.preferences}
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || !live.setPreferences) return;
        const input = readPreferencesInput({ bigThresholdMinor: minor, groups: selected });
        if (!input) {
          setError(
            selected.length === 0
              ? "Pilih setidaknya satu kategori."
              : "Masukkan batas rupiah lebih dari nol, dengan maksimal dua angka desimal.",
          );
          return;
        }
        setBusy(true);
        setError(null);
        try {
          await live.setPreferences(input);
          onSaved();
        } catch {
          setError("Pengaturan belum tersimpan. Coba lagi.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className={styles.preferenceField} disabled={busy}>
        <legend>Kategori pilihanmu</legend>
        <div className={styles.groupChoices}>
          {groups.map(({ id }) => (
            <label key={id} className={styles.groupChoice}>
              <input
                type="checkbox"
                checked={selected.includes(id)}
                onChange={(event) => {
                  setSelected((current) =>
                    event.target.checked
                      ? [...current, id]
                      : current.filter((group) => group !== id),
                  );
                }}
              />
              {groupLabel(id)}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className={styles.preferenceField} disabled={busy}>
        <legend>
          <label htmlFor="big-threshold">Batas pembayaran besar</label>
        </legend>
        <div className={styles.threshold}>
          <span aria-hidden="true">Rp</span>
          <input
            id="big-threshold"
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            aria-describedby={error ? "preferences-error" : undefined}
            aria-invalid={error !== null}
            onChange={(event) => {
              setAmount(event.target.value);
            }}
          />
          <BigPaymentHelp threshold={preferences.bigThresholdMinor} />
        </div>
      </fieldset>
      {error && (
        <p id="preferences-error" className={styles.failure} role="alert">
          {error}
        </p>
      )}
      <div className={styles.settingsActions}>
        <button type="submit" className={styles.button} disabled={busy} aria-busy={busy}>
          {busy ? "Menyimpan…" : onboarding ? "Lanjutkan" : "Simpan pengaturan"}
        </button>
      </div>
    </form>
  );
}

export function Settings(
  props: { onboarding: true; onDone: () => void } | { onboarding?: false; onStart: () => void },
) {
  const { live, wide } = useNota();
  const [step, setStep] = useState<"preferences" | "connect">("preferences");
  if (!live.preferences || !live.setPreferences)
    return (
      <>
        <h1 className={styles.screenTitle}>Pengaturan</h1>
        <p className={styles.lead} role="status">
          Memuat pengaturan…
        </p>
      </>
    );
  if (props.onboarding && step === "connect")
    return (
      <div className={styles.settingsContent}>
        <h1 className={styles.screenTitle}>Sambungkan Gmail</h1>
        {live.demo ? (
          <p className={styles.lead}>
            Demo memakai transaksi contoh. Masuk untuk menghubungkan Gmail milikmu.
          </p>
        ) : (
          <GmailControl />
        )}
        <button className={styles.button} data-quiet="" onClick={props.onDone}>
          {live.demo ? "Buka demo" : "Lewati, buka Fud"}
        </button>
      </div>
    );
  return (
    <div className={styles.settingsContent}>
      {props.onboarding ? (
        <div className={styles.setupHeader}>
          <h1 className={styles.screenTitle}>Atur Fud untukmu</h1>
          <Image
            src="/mascot-welcome-v1.png"
            alt=""
            width={150}
            height={150}
            sizes="150px"
            className={styles.setupMascot}
          />
        </div>
      ) : (
        <h1 className={styles.screenTitle}>Pengaturan</h1>
      )}
      <PreferencesForm
        key={JSON.stringify(live.preferences)}
        preferences={live.preferences}
        onboarding={props.onboarding === true}
        onSaved={() => {
          if (props.onboarding) setStep("connect");
          else toast.success("Pengaturan tersimpan.");
        }}
      />
      {!props.onboarding && (
        <>
          {!wide && <GmailControl />}
          <section className={styles.settingsSection}>
            <h2 className={styles.slipTitle}>Notifikasi</h2>
            {live.demo ? (
              <p className={styles.rule}>
                Notifikasi tersedia setelah masuk. Demo tidak mengirim notifikasi.
              </p>
            ) : (
              live.alerts && <PushControl {...live.alerts} />
            )}
          </section>
          {!live.demo && <AiControl />}
          {live.demo ? (
            <div className={styles.settingsActions}>
              {!wide && (
                <button className={styles.button} data-quiet="" onClick={live.demo.reset}>
                  Atur ulang demo
                </button>
              )}
              <button className={styles.button} data-quiet="" onClick={props.onStart}>
                Coba pengenalan
              </button>
            </div>
          ) : (
            <a className={styles.chip} href="/sign-out" onClick={signOut} onAuxClick={signOut}>
              Keluar
            </a>
          )}
        </>
      )}
    </div>
  );
}
