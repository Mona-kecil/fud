// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PushControl, type PushSettings } from "../app/push-control";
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
  settings = {
    publicKey: "BAECAw",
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

test("iPhone outside standalone shows Home Screen hint and requests no permission", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  await mount();
  expect(container.textContent).toBe("Add fud to your Home Screen for Alerts.");
  expect(notification.requestPermission).not.toHaveBeenCalled();
  expect(pushManager.getSubscription).not.toHaveBeenCalled();
});

test("unsupported Web Push shows the installation hint", async () => {
  vi.stubGlobal("navigator", { userAgent: "iPhone", platform: "iPhone", maxTouchPoints: 5 });
  await mount();
  expect(container.textContent).toContain("Home Screen");
});

test("denied permission names Settings", async () => {
  notification.permission = "denied";
  await mount();
  expect(container.textContent).toBe("Notifications are blocked in Settings.");
  expect(notification.requestPermission).not.toHaveBeenCalled();
});

test("a gesture requests permission before service worker awaits and saves the subscription", async () => {
  await mount();
  expect(button().textContent).toBe("Alert me when far above usual");
  events.splice(0);
  await click();
  expect(events[0]).toBe("permission");
  expect(pushManager.subscribe).toHaveBeenCalledWith({
    userVisibleOnly: true,
    applicationServerKey: Uint8Array.from([4, 1, 2, 3]),
  });
  expect(settings.subscribe).toHaveBeenCalledWith({
    endpoint: subscription.endpoint,
    p256dh: "fictional-key",
    auth: "fictional-auth",
  });
  expect(button().textContent).toBe("Far above Alert on · Turn off");
  await click();
  expect(settings.unsubscribe).toHaveBeenCalledWith({ endpoint: subscription.endpoint });
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  expect(button().textContent).toBe("Alert me when far above usual");
});

test("an existing browser subscription is restored without a permission request", async () => {
  pushManager.getSubscription.mockResolvedValue(subscription);
  await mount();
  expect(settings.subscribe).toHaveBeenCalledOnce();
  expect(button().textContent).toContain("Alert on");
  expect(notification.requestPermission).not.toHaveBeenCalled();
});

test("a denied prompt displays the blocked state without subscribing", async () => {
  notification.requestPermission.mockResolvedValue("denied");
  await mount();
  await click();
  expect(container.textContent).toBe("Notifications are blocked in Settings.");
  expect(pushManager.subscribe).not.toHaveBeenCalled();
});

test("dismissing permission leaves Alerts off", async () => {
  notification.requestPermission.mockResolvedValue("default");
  await mount();
  await click();
  expect(button().textContent).toBe("Alert me when far above usual");
  expect(pushManager.subscribe).not.toHaveBeenCalled();
});

test("missing VAPID setup disables the control", async () => {
  settings.publicKey = null;
  await mount();
  expect(button().disabled).toBe(true);
  expect(container.textContent).toContain("Alerts are not set up yet.");
});

test("a failed browser subscription reports an error and leaves a retry", async () => {
  pushManager.subscribe.mockRejectedValue(new Error("Push failed"));
  await mount();
  await click();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn’t change the Alert. Try again.",
  );
  expect(button().disabled).toBe(false);
  expect(settings.subscribe).not.toHaveBeenCalled();
});

test("failed service worker registration reports an error instead of waiting for ready", async () => {
  register.mockRejectedValue(new Error("Registration failed"));
  await mount();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Couldn’t check the Alert. Try again.",
  );
  expect(events).not.toContain("ready");
  register.mockResolvedValue({});
  await click();
  expect(button().textContent).toContain("Alert on");
});

test("a failed backend removal keeps the browser subscription for a retry", async () => {
  pushManager.getSubscription.mockResolvedValue(subscription);
  settings.unsubscribe = vi.fn().mockRejectedValue(new Error("Convex failed"));
  await mount();
  await click();
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
  expect(button().textContent).toContain("Alert on");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
});

test("the client registers the root service worker", async () => {
  await act(async () => root.render(createElement(ServiceWorker)));
  expect(register).toHaveBeenCalledWith("/sw.js");
});
