// @vitest-environment node

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";

const source = readFileSync(new URL("../static/sw.js", import.meta.url), "utf8");

function worker() {
  const handlers = new Map<string, (event: unknown) => void>();
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const clients = {
    matchAll: vi.fn().mockResolvedValue([]),
    openWindow: vi.fn().mockResolvedValue(undefined),
  };
  runInNewContext(source, {
    URL,
    self: {
      location: { origin: "https://fud.example.com" },
      registration: { showNotification },
      clients,
      addEventListener: (name: string, handler: (event: unknown) => void) =>
        handlers.set(name, handler),
    },
  });
  const dispatch = async (name: string, event: object) => {
    const handler = handlers.get(name);
    if (!handler) throw new Error(`Missing ${name} handler`);
    let work: Promise<unknown> = Promise.resolve();
    handler({
      ...event,
      waitUntil: (promise: Promise<unknown>) => {
        work = promise;
      },
    });
    await work;
  };
  return { showNotification, clients, dispatch };
}

test("push shows the payload and stores the URL for the click", async () => {
  const { showNotification, dispatch } = worker();
  await dispatch("push", {
    data: { json: () => ({ title: "Far above usual", body: "Everyday Rp 650 rb.", url: "/" }) },
  });
  expect(showNotification).toHaveBeenCalledWith("Far above usual", {
    body: "Everyday Rp 650 rb.",
    icon: "/icons/icon-192.png",
    data: { url: "/" },
  });
});

test("notification click navigates and focuses an open fud window", async () => {
  const { clients, dispatch } = worker();
  const window = {
    url: "https://fud.example.com/trends",
    navigate: vi.fn().mockResolvedValue(undefined),
    focus: vi.fn().mockResolvedValue(undefined),
  };
  clients.matchAll.mockResolvedValue([window]);
  const close = vi.fn();
  await dispatch("notificationclick", { notification: { close, data: { url: "/" } } });
  expect(close).toHaveBeenCalledOnce();
  expect(clients.matchAll).toHaveBeenCalledWith({ type: "window", includeUncontrolled: true });
  expect(window.navigate).toHaveBeenCalledWith("https://fud.example.com/");
  expect(window.focus).toHaveBeenCalledOnce();
  expect(clients.openWindow).not.toHaveBeenCalled();
});

test("notification click opens fud when no window exists and defaults to the root URL", async () => {
  const { clients, dispatch } = worker();
  await dispatch("notificationclick", { notification: { close: vi.fn() } });
  expect(clients.openWindow).toHaveBeenCalledWith("https://fud.example.com/");
});

test("notification click rejects another origin", async () => {
  const { clients, dispatch } = worker();
  await dispatch("notificationclick", {
    notification: { close: vi.fn(), data: { url: "https://other.example.com/" } },
  });
  expect(clients.matchAll).not.toHaveBeenCalled();
  expect(clients.openWindow).not.toHaveBeenCalled();
});
