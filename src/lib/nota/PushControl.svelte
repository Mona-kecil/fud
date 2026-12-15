<script lang="ts">
  import styles from "../../../app/nota/nota.module.css";

  import type { PushSettings, PushState } from "../record-types";
  function applicationServerKey(key: string) {
    const base64 = key.replace(/-/g, "+").replace(/_/g, "/");
    return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  }
  function subscriptionFields(subscription: PushSubscription) {
    const { endpoint, keys } = subscription.toJSON();
    if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("Web Push keys are missing.");
    return { endpoint, p256dh: keys.p256dh, auth: keys.auth };
  }
  let { publicKey, readState, subscribe, unsubscribe }: PushSettings = $props();
  let pushState = $state<PushState>({ kind: "loading" });
  let help = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  const check = async () => {
    pushState = { kind: "loading" };
    error = null;
    try {
      pushState = await readState();
    } catch {
      pushState = { kind: "failed" };
      error = "Notifikasi belum dapat diperiksa. Periksa koneksi lalu coba lagi.";
    }
  };
  $effect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const next = await readState();
        if (active) pushState = next;
      } catch {
        if (active) {
          pushState = { kind: "failed" };
          error = "Notifikasi belum dapat diperiksa. Periksa koneksi lalu coba lagi.";
        }
      }
    };
    void refresh();
    return () => {
      active = false;
    };
  });
  const toggle = async () => {
    if (busy) return;
    if (pushState.kind === "failed") return check();
    if (pushState.kind !== "ready" || (!pushState.subscription && !publicKey)) {
      help = !help;
      return;
    }
    busy = true;
    error = null;
    try {
      if (pushState.subscription) {
        await unsubscribe({ endpoint: pushState.subscription.endpoint });
        await pushState.subscription.unsubscribe();
        pushState = { kind: "ready", subscription: null };
      } else {
        // Permission must be requested before any other await to keep the iOS user gesture.
        const permission = await Notification.requestPermission();
        if (permission === "denied") {
          pushState = { kind: "blocked" };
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
        pushState = { kind: "ready", subscription };
      }
    } catch {
      error = "Notifikasi belum berubah. Periksa koneksi lalu coba lagi.";
    } finally {
      busy = false;
    }
  };
</script>

<div class={styles.alertControl}>
  <button
    class={styles.button}
    data-quiet=""
    disabled={busy || pushState.kind === "loading"}
    aria-busy={busy || pushState.kind === "loading"}
    aria-expanded={pushState.kind === "blocked" ||
    pushState.kind === "homeScreen" ||
    pushState.kind === "unsupported" ||
    (pushState.kind === "ready" && !pushState.subscription && !publicKey)
      ? help
      : undefined}
    onclick={() => void toggle()}
  >
    {pushState.kind === "loading"
      ? "Memeriksa notifikasi…"
      : pushState.kind === "failed"
        ? "Periksa lagi"
        : busy
          ? "Menyimpan…"
          : pushState.kind === "blocked"
            ? "Izin notifikasi diblokir"
            : pushState.kind === "homeScreen"
              ? "Pasang Fud untuk notifikasi"
              : pushState.kind === "unsupported"
                ? "Dukungan notifikasi"
                : pushState.kind === "ready" && pushState.subscription
                  ? "Matikan notifikasi"
                  : "Aktifkan notifikasi"}
  </button>

  {#if pushState.kind === "ready" && pushState.subscription}
    <p role="status">Notifikasi aktif di perangkat ini.</p>
  {/if}

  {#if help && pushState.kind === "blocked"}
    <p role="status">
      Izin notifikasi diblokir. Buka pengaturan situs di browser, izinkan notifikasi untuk Fud, lalu
      muat ulang halaman.
    </p>
  {/if}

  {#if help && pushState.kind === "homeScreen"}
    <p role="status">
      Di iPhone atau iPad dengan iOS 16.4 ke atas, buka Fud di Safari, pilih Bagikan → Tambahkan ke
      Layar Utama, lalu buka Fud dari sana.
    </p>
  {/if}

  {#if help && pushState.kind === "unsupported"}
    <p role="status">
      Browser ini belum mendukung Web Push. Buka Fud di browser yang mendukung notifikasi, seperti
      Chrome, Edge, atau Safari yang diperbarui.
    </p>
  {/if}

  {#if help && pushState.kind === "ready" && !pushState.subscription && !publicKey}
    <p role="status">
      Konfigurasi notifikasi Fud belum tersedia. Muat ulang halaman untuk memeriksa lagi. Jika tetap
      muncul, hubungi pengelola Fud.
    </p>
  {/if}

  <p>
    Fud memberi tahu saat total pengeluaran bulan ini jauh di atas kebiasaan. Izin berlaku untuk
    perangkat ini.
  </p>

  {#if error}
    <p role="alert">{error}</p>
  {/if}
</div>
