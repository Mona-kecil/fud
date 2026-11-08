import { jakartaDate, shownMonth } from "../../app/month";
import * as api from "../../app/data";
import { readSnapshot, saveSnapshot } from "../../app/snapshot";
import type { Bootstrap } from "./bootstrap";
import type { Live, PayeeData, PushState, RecordData } from "./record-types";
import { createResource } from "./resource.svelte";
import { readPushState } from "./push";

type OwnerBootstrap = Extract<Bootstrap, { kind: "owner" }>;
export function createOwner(bootstrap: OwnerBootstrap, url: () => URL) {
  let now = $state(bootstrap.now);
  let revision = $state(0);
  let mounted = false;
  let disposed = false;
  let push: Promise<PushState> | null = null;
  const today = $derived(jakartaDate(now));
  const currentMonth = $derived(today.slice(0, 7));
  const month = $derived(shownMonth(url().searchParams.get("month"), currentMonth));
  const record = createResource<RecordData>(bootstrap.recordPath, bootstrap.record, {
    read: (path) => readSnapshot(bootstrap.owner, path),
    save: (path, data) => saveSnapshot(bootstrap.owner, path, data),
  });
  const gmail = createResource(
    "gmail",
    bootstrap.gmail ? { kind: "ready", data: bootstrap.gmail } : undefined,
  );
  const payees = new Map<string, ReturnType<typeof createResource<PayeeData | null>>>();
  const payeePath = (name: string, date: string) =>
    `payee?${new URLSearchParams({ name, today: date })}`;
  if (bootstrap.payee) {
    const { name, data } = bootstrap.payee;
    const resource = createResource<PayeeData | null>(payeePath(name, jakartaDate(bootstrap.now)), {
      kind: "ready",
      data,
    });
    payees.set(payeePath(name, jakartaDate(bootstrap.now)), resource);
  }
  const requestedPayees = new Set<string>();
  function ensurePayee(path: string) {
    if (disposed || payees.has(path)) return;
    requestedPayees.delete(path);
    const resource = createResource<PayeeData | null>(path);
    payees.set(path, resource);
    revision++;
    void resource.mount();
  }
  const known = new Map<string, Set<string>>();
  let unseen = $state<ReadonlySet<string>>(new Set());
  function updateUnseen() {
    if (record.snapshot || !record.data) return;
    const ids = record.data.data.transactions.map(({ _id }) => _id);
    const seen = known.get(month);
    if (!seen) {
      known.set(month, new Set(ids));
      return;
    }
    const fresh = ids.filter((id) => !seen.has(id));
    for (const id of fresh) seen.add(id);
    if (fresh.length) unseen = new Set([...unseen, ...fresh]);
  }
  const readPush = () =>
    (push ??= readPushState(api.ownsPushSubscription).catch((error) => {
      push = null;
      throw error;
    }));
  async function refresh(retain = false) {
    now = Date.now();
    await Promise.all([
      record.refresh(retain, `dashboard?${new URLSearchParams({ month, today })}`),
      gmail.refresh(),
    ]);
    if (disposed) return;
    for (const resource of payees.values()) resource.dispose();
    payees.clear();
    revision++;
    updateUnseen();
  }
  const live: Live = {
    get preferences() {
      return record.data?.preferences;
    },
    setPreferences: async (input) => {
      const preferences = await api.savePreferences(input);
      if (!disposed) await refresh();
      return preferences;
    },
    alerts: {
      get publicKey() {
        return record.data?.publicKey;
      },
      readState: readPush,
      subscribe: async (input) => {
        await api.subscribe(input);
        push = null;
      },
      unsubscribe: async (input) => {
        await api.unsubscribe(input);
        push = null;
      },
    },
    get now() {
      return now;
    },
    get today() {
      return today;
    },
    get month() {
      return month;
    },
    get currentMonth() {
      return currentMonth;
    },
    get data() {
      return record.data === null ? null : record.data?.data;
    },
    get trends() {
      return record.data === null ? null : record.data?.trends;
    },
    get emails() {
      return record.data === null ? null : record.data?.emails;
    },
    get latestEmailAt() {
      return record.data === null ? null : record.data?.latestEmailAt;
    },
    get unseen() {
      return unseen;
    },
    markSeen(id) {
      if (unseen.has(id)) unseen = new Set([...unseen].filter((item) => item !== id));
    },
    usePayee(name, date) {
      void revision;
      if (record.authFailed || !name.trim() || name.length > 200) return null;
      const path = payeePath(name, date);
      const resource = payees.get(path);
      if (!resource) {
        requestedPayees.add(path);
        if (mounted) queueMicrotask(() => ensurePayee(path));
        return undefined;
      }
      return resource.data;
    },
    refresh: () => refresh(true),
    get refreshing() {
      return record.loading || gmail.loading;
    },
    get refreshError() {
      return record.failed;
    },
    setPayeeGroup: async (counterparty, group) => {
      await api.setPayeeGroup(counterparty, group);
      if (!disposed) await refresh();
    },
    endRepeatingPayment: async (payment) => {
      await api.endRepeatingPayment(payment);
      if (!disposed) await refresh();
    },
    gmail: {
      get status() {
        return record.authFailed ? null : gmail.data;
      },
      connect: api.connectGmail,
      import: async () => {
        await api.importGmail();
        if (!disposed) await refresh();
      },
      disconnect: async () => {
        const result = await api.disconnectGmail();
        if (!disposed) await refresh();
        return result;
      },
    },
  };
  return {
    live,
    sync() {
      record.select(`dashboard?${new URLSearchParams({ month, today })}`);
      updateUnseen();
    },
    mount() {
      mounted = true;
      void record.mount();
      if (!record.authFailed) {
        void gmail.mount();
        for (const resource of payees.values()) void resource.mount();
        for (const path of requestedPayees) ensurePayee(path);
        void readPush().catch(() => {});
      }
    },
    dispose() {
      disposed = true;
      record.dispose();
      gmail.dispose();
      for (const resource of payees.values()) resource.dispose();
      payees.clear();
      requestedPayees.clear();
      known.clear();
    },
  };
}
