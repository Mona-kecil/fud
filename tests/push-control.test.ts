// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PushControl, readPushState, type PushSettings } from "../app/push-control";
import { ServiceWorker } from "../app/service-worker";

let root: Root;
let container: HTMLDivElement;
const events: string[] = [];
const subscription = {
  endpoint: "https://push.example.com/fictional",
  toJSON: () => ({
    endpoint: "https://push.example.com/fictional",
    keys: { p256dh: "fictional-key", auth: "fictional-auth" },
  }),
  unsubscribe: vi.fn(),
};
const pushManager = { getSubscription: vi.fn(), subscribe: vi.fn() };
const notification = { permission: "default", requestPermission: vi.fn() };
const register = vi.fn();
const owns = vi.fn();
let settings: PushSettings;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("PushManager", class {});
  notification.permission = "default";
  notification.requestPermission.mockReset().mockImplementation(() => {
    events.push("permission");
    return Promise.resolve("granted");
  });
  vi.stubGlobal("Notification", notification);
  vi.stubGlobal("navigator", {
    userAgent: "iPhone",
    platform: "iPhone",
    maxTouchPoints: 5,
    serviceWorker: {
      register,
      get ready() {
        events.push("ready");
        return Promise.resolve({ pushManager });
      },
    },
  });
  register.mockReset().mockResolvedValue({});
  pushManager.getSubscription.mockReset().mockResolvedValue(null);
  pushManager.subscribe.mockReset().mockResolvedValue(subscription);
  subscription.unsubscribe.mockReset().mockResolvedValue(true);
  owns.mockReset().mockResolvedValue(true);
  settings = {
    publicKey: "BAECAw",
    readState: () => readPushState(owns),
    subscribe: vi.fn().mockResolvedValue(null),
    unsubscribe: vi.fn().mockResolvedValue(null),
  };
  events.splice(0);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const mount = () => act(async () => root.render(createElement(PushControl, settings)));
const button = () => {
  const control = container.querySelector("button");
  if (!control) throw new Error("Alert control is missing.");
  return control;
};
const click = () => act(async () => button().click());

test("an uninstalled iPhone must show reachable Home Screen instructions without subscribing", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  await mount();
  expect(button().textContent).toBe("Pasang Fud untuk notifikasi");
  expect(button().disabled).toBe(false);
  expect(button().getAttribute("aria-expanded")).toBe("false");
  await click();
  expect(button().getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "buka Fud di Safari, pilih Bagikan → Tambahkan ke Layar Utama, lalu buka Fud dari sana.",
  );
  expect(container.textContent).not.toContain("Notifikasi aktif di perangkat ini.");
  expect(notification.requestPermission).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  expect(pushManager.getSubscription).not.toHaveBeenCalled();
  expect(pushManager.subscribe).not.toHaveBeenCalled();
  expect(settings.subscribe).not.toHaveBeenCalled();
});

test("unsupported Web Push must show browser instructions without claiming notifications are active", async () => {
  vi.stubGlobal("navigator", { userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 5 });
  await mount();
  expect(button().textContent).toBe("Dukungan notifikasi");
  expect(button().disabled).toBe(false);
  expect(button().getAttribute("aria-expanded")).toBe("false");
  await click();
  expect(button().getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Browser ini belum mendukung Web Push. Buka Fud di browser yang mendukung notifikasi,",
  );
  expect(container.textContent).not.toContain("Notifikasi aktif di perangkat ini.");
  expect(notification.requestPermission).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  expect(pushManager.subscribe).not.toHaveBeenCalled();
  expect(settings.subscribe).not.toHaveBeenCalled();
});

test("denied permission must leave settings instructions reachable without requesting permission again", async () => {
  notification.permission = "denied";
  await mount();
  expect(button().textContent).toBe("Izin notifikasi diblokir");
  expect(button().disabled).toBe(false);
  button().focus();
  expect(document.activeElement).toBe(button());
  expect(button().getAttribute("aria-expanded")).toBe("false");
  await click();
  expect(button().getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Buka pengaturan situs di browser, izinkan notifikasi untuk Fud, lalu muat ulang halaman.",
  );
  await click();
  expect(button().getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(notification.requestPermission).not.toHaveBeenCalled();
  expect(register).not.toHaveBeenCalled();
  expect(pushManager.subscribe).not.toHaveBeenCalled();
  expect(settings.subscribe).not.toHaveBeenCalled();
});

test("enabling must preserve the permission gesture and subscription payload before allowing removal", async () => {
  await mount();
  expect(button().textContent).toBe("Aktifkan notifikasi");
  events.splice(0);
  await click();
  expect(events[0]).toBe("permission");
  expect(pushManager.subscribe).toHaveBeenCalledWith({
    userVisibleOnly: true,
    applicationServerKey: Uint8Array.from([4, 1, 2, 3]),
  });
  expect(settings.subscribe).toHaveBeenCalledExactlyOnceWith({
    endpoint: subscription.endpoint,
    p256dh: "fictional-key",
    auth: "fictional-auth",
  });
  expect(button().textContent).toBe("Matikan notifikasi");
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "Notifikasi aktif di perangkat ini.",
  );
  await click();
  expect(settings.unsubscribe).toHaveBeenCalledExactlyOnceWith({ endpoint: subscription.endpoint });
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  expect(button().textContent).toBe("Aktifkan notifikasi");
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(notification.requestPermission).toHaveBeenCalledOnce();
});

test("a previous Owner's browser subscription must stay off until the current Owner enables alerts", async () => {
  owns.mockResolvedValue(false);
  pushManager.getSubscription.mockResolvedValue(subscription);
  await mount();
  expect(settings.subscribe).not.toHaveBeenCalled();
  expect(button().textContent).toBe("Aktifkan notifikasi");
  expect(container.textContent).not.toContain("Notifikasi aktif di perangkat ini.");
  expect(notification.requestPermission).not.toHaveBeenCalled();
  expect(pushManager.subscribe).not.toHaveBeenCalled();
  expect(owns).toHaveBeenCalledExactlyOnceWith(subscription.endpoint);
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  await click();
  expect(settings.subscribe).toHaveBeenCalledExactlyOnceWith({
    endpoint: subscription.endpoint,
    p256dh: "fictional-key",
    auth: "fictional-auth",
  });
  expect(button().textContent).toBe("Matikan notifikasi");
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "Notifikasi aktif di perangkat ini.",
  );
  expect(notification.requestPermission).toHaveBeenCalledOnce();
});

test("the same Owner's saved device remains active on reload without resubscribing", async () => {
  pushManager.getSubscription.mockResolvedValue(subscription);
  await mount();
  expect(button().textContent).toBe("Matikan notifikasi");
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "Notifikasi aktif di perangkat ini.",
  );
  expect(settings.subscribe).not.toHaveBeenCalled();
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
  expect(notification.requestPermission).not.toHaveBeenCalled();
  expect(pushManager.subscribe).not.toHaveBeenCalled();
});

test("a failed reload check preserves the subscription and retries verification without requesting permission", async () => {
  pushManager.getSubscription.mockResolvedValue(subscription);
  owns.mockRejectedValue(new Error("Fixture connection failure"));
  await mount();
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
  expect(settings.subscribe).not.toHaveBeenCalled();
  expect(button().textContent).toBe("Periksa lagi");
  expect(container.textContent).not.toContain("Notifikasi aktif di perangkat ini.");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Notifikasi belum dapat diperiksa. Periksa koneksi lalu coba lagi.",
  );
  owns.mockResolvedValue(true);
  await click();
  expect(notification.requestPermission).not.toHaveBeenCalled();
  expect(settings.subscribe).not.toHaveBeenCalled();
  expect(button().textContent).toBe("Matikan notifikasi");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("denying the prompt must open settings help on the next click without another permission request", async () => {
  notification.requestPermission.mockResolvedValue("denied");
  await mount();
  await click();
  expect(button().textContent).toBe("Izin notifikasi diblokir");
  expect(button().disabled).toBe(false);
  await click();
  expect(button().getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Buka pengaturan situs di browser, izinkan notifikasi untuk Fud, lalu muat ulang halaman.",
  );
  expect(notification.requestPermission).toHaveBeenCalledOnce();
  expect(pushManager.subscribe).not.toHaveBeenCalled();
  expect(settings.subscribe).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("Notifikasi aktif di perangkat ini.");
});

test("dismissing permission must leave notifications off without saving a subscription", async () => {
  notification.requestPermission.mockResolvedValue("default");
  await mount();
  await click();
  expect(button().textContent).toBe("Aktifkan notifikasi");
  expect(button().disabled).toBe(false);
  expect(pushManager.subscribe).not.toHaveBeenCalled();
  expect(settings.subscribe).not.toHaveBeenCalled();
  expect(container.querySelector('[role="status"]')).toBeNull();
});

test("missing VAPID setup must show configuration help without requesting permission or claiming success", async () => {
  settings.publicKey = null;
  await mount();
  expect(button().textContent).toBe("Aktifkan notifikasi");
  expect(button().disabled).toBe(false);
  expect(button().getAttribute("aria-expanded")).toBe("false");
  await click();
  expect(button().getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[role="status"]')?.textContent).toContain(
    "Konfigurasi notifikasi Fud belum tersedia. Muat ulang halaman untuk memeriksa lagi.",
  );
  expect(container.textContent).not.toContain("Notifikasi aktif di perangkat ini.");
  expect(notification.requestPermission).not.toHaveBeenCalled();
  expect(pushManager.subscribe).not.toHaveBeenCalled();
  expect(settings.subscribe).not.toHaveBeenCalled();
});

test("a failed browser subscription must report an error and allow a successful retry", async () => {
  pushManager.subscribe.mockRejectedValueOnce(new Error("Push failed"));
  await mount();
  await click();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Notifikasi belum berubah. Periksa koneksi lalu coba lagi.",
  );
  expect(button().disabled).toBe(false);
  expect(button().textContent).toBe("Aktifkan notifikasi");
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(settings.subscribe).not.toHaveBeenCalled();
  await click();
  expect(settings.subscribe).toHaveBeenCalledExactlyOnceWith({
    endpoint: subscription.endpoint,
    p256dh: "fictional-key",
    auth: "fictional-auth",
  });
  expect(button().textContent).toBe("Matikan notifikasi");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("failed service worker registration must report an error without waiting for ready and allow retry", async () => {
  register.mockRejectedValue(new Error("Registration failed"));
  await mount();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Notifikasi belum dapat diperiksa. Periksa koneksi lalu coba lagi.",
  );
  expect(events).not.toContain("ready");
  expect(settings.subscribe).not.toHaveBeenCalled();
  register.mockResolvedValue({});
  await click();
  expect(button().textContent).toBe("Aktifkan notifikasi");
  await click();
  expect(button().textContent).toBe("Matikan notifikasi");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("a failed backend removal must retain the browser subscription until a successful retry", async () => {
  pushManager.getSubscription.mockResolvedValue(subscription);
  settings.unsubscribe = vi
    .fn()
    .mockRejectedValueOnce(new Error("Removal failed"))
    .mockResolvedValue(null);
  await mount();
  await click();
  expect(settings.unsubscribe).toHaveBeenCalledExactlyOnceWith({ endpoint: subscription.endpoint });
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
  expect(button().textContent).toBe("Matikan notifikasi");
  expect(button().disabled).toBe(false);
  expect(container.querySelector('[role="status"]')?.textContent).toBe(
    "Notifikasi aktif di perangkat ini.",
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Notifikasi belum berubah. Periksa koneksi lalu coba lagi.",
  );
  await click();
  expect(settings.unsubscribe).toHaveBeenNthCalledWith(2, { endpoint: subscription.endpoint });
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  expect(button().textContent).toBe("Aktifkan notifikasi");
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("the client registers the root service worker", async () => {
  await act(async () => root.render(createElement(ServiceWorker)));
  expect(register).toHaveBeenCalledWith("/sw.js");
});
