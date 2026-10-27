"use client";

import { useEffect, useState } from "react";
import styles from "./nota/nota.module.css";

export type PushSettings = {
  publicKey: string | null | undefined;
  readState: () => Promise<PushState>;
  subscribe: (subscription: { endpoint: string; p256dh: string; auth: string }) => Promise<unknown>;
  unsubscribe: (subscription: { endpoint: string }) => Promise<unknown>;
};

type PushState =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "homeScreen" }
  | { kind: "unsupported" }
  | { kind: "blocked" }
  | { kind: "ready"; subscription: PushSubscription | null };

function applicationServerKey(key: string) {
  const base64 = key.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

function subscriptionFields(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("Web Push keys are missing.");
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

export async function readPushState(
  owns: (endpoint: string) => Promise<boolean>,
): Promise<PushState> {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator && navigator.standalone === true);
  // iPadOS can report a Mac user agent; this checks the iOS installation requirement.
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios && !standalone) return { kind: "homeScreen" };
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window))
    return { kind: "unsupported" };
  if (Notification.permission === "denied") return { kind: "blocked" };
  await navigator.serviceWorker.register("/sw.js");
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    if (await owns(subscription.endpoint)) return { kind: "ready", subscription };
    // Browser permission survives sign-out; it is not consent for the next Owner.
    await subscription.unsubscribe();
  }
  return { kind: "ready", subscription: null };
}

export function PushControl({ publicKey, readState, subscribe, unsubscribe }: PushSettings) {
  const [state, setState] = useState<PushState>({ kind: "loading" });
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setState({ kind: "loading" });
    setError(null);
    try {
      setState(await readState());
    } catch {
      setState({ kind: "failed" });
      setError("Notifikasi belum dapat diperiksa. Periksa koneksi lalu coba lagi.");
    }
  };

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const state = await readState();
        if (active) setState(state);
      } catch {
        if (active) {
          setState({ kind: "failed" });
          setError("Notifikasi belum dapat diperiksa. Periksa koneksi lalu coba lagi.");
        }
      }
    };
    void refresh();
    return () => {
      active = false;
    };
  }, [readState]);

  const toggle = async () => {
    if (busy) return;
    if (state.kind === "failed") return check();
    if (state.kind !== "ready" || (!state.subscription && !publicKey)) {
      setHelp((current) => !current);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (state.subscription) {
        await unsubscribe({ endpoint: state.subscription.endpoint });
        await state.subscription.unsubscribe();
        setState({ kind: "ready", subscription: null });
      } else {
        // Permission must be requested before any other await to keep the iOS user gesture.
        const permission = await Notification.requestPermission();
        if (permission === "denied") {
          setState({ kind: "blocked" });
          return;
        }
        if (permission !== "granted" || !publicKey) return;
        await navigator.serviceWorker.register("/sw.js");
        const registration = await navigator.serviceWorker.ready;
        const subscription =
          (await registration.pushManager.getSubscription()) ??
          (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: applicationServerKey(publicKey),
          }));
        await subscribe(subscriptionFields(subscription));
        setState({ kind: "ready", subscription });
      }
    } catch {
      setError("Notifikasi belum berubah. Periksa koneksi lalu coba lagi.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.alertControl}>
      <button
        className={styles.button}
        data-quiet=""
        disabled={busy || state.kind === "loading"}
        aria-busy={busy || state.kind === "loading"}
        aria-expanded={
          state.kind === "blocked" ||
          state.kind === "homeScreen" ||
          state.kind === "unsupported" ||
          (state.kind === "ready" && !state.subscription && !publicKey)
            ? help
            : undefined
        }
        onClick={() => void toggle()}
      >
        {state.kind === "loading"
          ? "Memeriksa notifikasi…"
          : state.kind === "failed"
            ? "Periksa lagi"
            : busy
              ? "Menyimpan…"
              : state.kind === "blocked"
                ? "Izin notifikasi diblokir"
                : state.kind === "homeScreen"
                  ? "Pasang Fud untuk notifikasi"
                  : state.kind === "unsupported"
                    ? "Dukungan notifikasi"
                    : state.kind === "ready" && state.subscription
                      ? "Matikan notifikasi"
                      : "Aktifkan notifikasi"}
      </button>
      {state.kind === "ready" && state.subscription && (
        <p role="status">Notifikasi aktif di perangkat ini.</p>
      )}
      {help && state.kind === "blocked" && (
        <p role="status">
          Izin notifikasi diblokir. Buka pengaturan situs di browser, izinkan notifikasi untuk Fud,
          lalu muat ulang halaman.
        </p>
      )}
      {help && state.kind === "homeScreen" && (
        <p role="status">
          Di iPhone atau iPad dengan iOS 16.4 ke atas, buka Fud di Safari, pilih Bagikan → Tambahkan
          ke Layar Utama, lalu buka Fud dari sana.
        </p>
      )}
      {help && state.kind === "unsupported" && (
        <p role="status">
          Browser ini belum mendukung Web Push. Buka Fud di browser yang mendukung notifikasi,
          seperti Chrome, Edge, atau Safari yang diperbarui.
        </p>
      )}
      {help && state.kind === "ready" && !state.subscription && !publicKey && (
        <p role="status">
          Konfigurasi notifikasi Fud belum tersedia. Muat ulang halaman untuk memeriksa lagi. Jika
          tetap muncul, hubungi pengelola Fud.
        </p>
      )}
      <p>
        Fud memberi tahu saat pengeluaran harian jauh di atas kebiasaan. Izin berlaku untuk
        perangkat ini.
      </p>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
