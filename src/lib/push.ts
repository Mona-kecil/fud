import type { PushState } from "./record-types";
export type { PushState, PushSettings } from "./record-types";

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
