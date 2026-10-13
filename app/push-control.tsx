"use client";

import { useEffect, useState } from "react";
import type { FunctionArgs } from "convex/server";
import type { api } from "../convex/_generated/api";
import styles from "./nota/nota.module.css";

export type PushSettings = {
  publicKey: string | null | undefined;
  subscribe: (
    subscription: FunctionArgs<typeof api.pushSubscriptions.subscribe>,
  ) => Promise<unknown>;
  unsubscribe: (
    subscription: FunctionArgs<typeof api.pushSubscriptions.unsubscribe>,
  ) => Promise<unknown>;
};

type PushState =
  | { kind: "loading" }
  | { kind: "homeScreen" }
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

async function readPushState(subscribe: PushSettings["subscribe"]): Promise<PushState> {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator && navigator.standalone === true);
  // iPadOS can report a Mac user agent; this checks the iOS installation requirement.
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window) ||
    (ios && !standalone)
  )
    return { kind: "homeScreen" };
  if (Notification.permission === "denied") return { kind: "blocked" };
  await navigator.serviceWorker.register("/sw.js");
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) await subscribe(subscriptionFields(subscription));
  return { kind: "ready", subscription };
}

export function PushControl({ publicKey, subscribe, unsubscribe }: PushSettings) {
  const [state, setState] = useState<PushState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const state = await readPushState(subscribe);
        if (active) setState(state);
      } catch {
        if (active) {
          setState({ kind: "ready", subscription: null });
          setError("Couldn’t check the Alert. Try again.");
        }
      }
    };
    void refresh();
    return () => {
      active = false;
    };
  }, [subscribe]);

  const toggle = async () => {
    if (state.kind !== "ready" || busy) return;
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
      setError("Couldn’t change the Alert. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.alertControl}>
      {state.kind === "homeScreen" ? (
        <p>Add fud to your Home Screen for Alerts.</p>
      ) : state.kind === "blocked" ? (
        <p>Notifications are blocked in Settings.</p>
      ) : state.kind === "loading" ? (
        <p role="status">Checking Alerts…</p>
      ) : (
        <>
          <button
            className={styles.chip}
            disabled={busy || (!state.subscription && !publicKey)}
            aria-busy={busy}
            onClick={() => {
              void toggle();
            }}
          >
            {state.subscription ? "Far above Alert on · Turn off" : "Alert me when far above usual"}
          </button>
          {publicKey === null && !state.subscription && <p>Alerts are not set up yet.</p>}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
