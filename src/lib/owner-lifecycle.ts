import { jakartaDate } from "../../app/month";
import { generationKey } from "../../app/snapshot";
import type { createOwner } from "./owner.svelte";

function generation() {
  try {
    return localStorage.getItem(generationKey);
  } catch {
    return null;
  }
}

export function mountOwner(owner: ReturnType<typeof createOwner>) {
  const initialGeneration = generation();
  let wakeTimer: number | undefined;
  let hiddenAt: number | undefined;

  function pause() {
    hiddenAt ??= Date.now();
    owner.pause();
    window.clearTimeout(wakeTimer);
  }
  function resume() {
    if (document.visibilityState === "hidden") return pause();
    // A frozen page can miss the storage event when another tab signs out.
    if (generation() !== initialGeneration) return reload();
    const now = Date.now();
    const delay = owner.resume(now, hiddenAt);
    hiddenAt = undefined;
    window.clearTimeout(wakeTimer);
    if (delay === undefined) return;
    const midnight = Date.parse(`${jakartaDate(now)}T24:00:00+07:00`);
    wakeTimer = window.setTimeout(resume, Math.min(delay, midnight - now));
  }
  function reload() {
    dispose();
    window.location.reload();
  }
  function changed(event: StorageEvent) {
    if (event.key === generationKey) reload();
  }
  function dispose() {
    window.clearTimeout(wakeTimer);
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("pagehide", pause);
    window.removeEventListener("pageshow", resume);
    window.removeEventListener("focus", resume);
    window.removeEventListener("storage", changed);
    owner.dispose();
  }

  owner.mount();
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", resume);
  window.addEventListener("focus", resume);
  window.addEventListener("storage", changed);
  resume();
  return dispose;
}
