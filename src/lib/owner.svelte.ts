import { jakartaDate, shownMonth } from "../../app/month";
import { defaultPreferences } from "../../domain/preferences";
import { recordPathFor } from "../../app/recordPath";
import * as api from "../../app/data";
import { readSnapshot, saveSnapshot } from "../../app/snapshot";
import type { Bootstrap } from "./bootstrap";
import type { Live, PayeeData, PushState, RecordData, OwnerRecord } from "./record-types";
import { createResource } from "./resource.svelte";
import { readPushState } from "./push";

type OwnerBootstrap = Extract<Bootstrap, { kind: "owner" }>;
// Visible tabs check for changes more often than the background importer.
const refreshInterval = 5 * 60_000;

export function createOwner(bootstrap: OwnerBootstrap, url: () => URL) {
  let now = $state(bootstrap.now);
  let revision = $state(0);
  let mounted = false;
  let disposed = false;
  let push: Promise<PushState> | null = null;
  const today = $derived(jakartaDate(now));
  const currentMonth = $derived(today.slice(0, 7));
  const month = $derived(shownMonth(url().searchParams.get("month"), currentMonth));
  const recordPath = $derived(recordPathFor(url(), month, today));
  const details = createResource<RecordData["data"]["transactions"]>(null);
  let historyRevision = $state<string | null>(null);
  const historyPath = $derived(`history?today=${today}`);
  const record = createResource<OwnerRecord>(bootstrap.recordPath, bootstrap.record, {
    async fetch(path, previous) {
      if (previous && "revision" in previous && path === `home?today=${previous.today}`) {
        const next = await api.read<OwnerRecord | { unchanged: true }>(
          path + "&revision=" + encodeURIComponent(previous.revision),
        );
        return "unchanged" in next ? previous : next;
      }
      return api.read<OwnerRecord>(path);
    },
    async read(path) {
      // Storage keeps one snapshot per month, but Pace and Trends depend on the day.
      const saved = await readSnapshot(bootstrap.owner, path);
      return saved && ("revision" in saved ? saved.today : saved.trends.today) === today
        ? saved
        : undefined;
    },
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
    if (disposed || !requestedPayees.delete(path) || record.authFailed) return;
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
    const key = ("revision" in record.data ? "home:" : "month:") + month;
    const seen = known.get(key);
    if (!seen) {
      known.set(key, new Set(ids));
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
  function clearPayees(retain?: string) {
    for (const [key, resource] of payees) {
      if (key === retain) {
        // Keep an open correction and its focus during an automatic update.
        if (!resource.loading) void resource.refresh(true);
      } else {
        resource.dispose();
        payees.delete(key);
      }
    }
    requestedPayees.clear();
    revision++;
  }
  let refreshId = 0;
  let importTimer: number | undefined;
  let importChecks = 0;
  function pause() {
    window.clearTimeout(importTimer);
    importTimer = undefined;
  }
  let syncing = false;
  async function syncOnOpen() {
    const connection = gmail.data?.connection;
    if (
      disposed ||
      denied ||
      syncing ||
      document.visibilityState === "hidden" ||
      connection?.status !== "idle" ||
      !connection.lastImportedAt ||
      Date.now() - connection.lastImportedAt < refreshInterval
    )
      return;
    syncing = true;
    try {
      await api.syncGmail();
      if (disposed || denied) return;
      await gmail.refresh();
      if (disposed || denied || gmail.failed) return;
      if (gmail.data?.connection?.status === "idle") await refresh(true, Date.now());
      else watchImport();
    } catch {
      // A claimed run is resumable by Cron even if the queue send failed.
    } finally {
      syncing = false;
    }
  }
  function watchImport() {
    if (disposed || record.authFailed || record.failed || gmail.failed) return;
    if (gmail.data?.connection?.status !== "importing") {
      importChecks = 0;
      return;
    }
    if (importTimer !== undefined || document.visibilityState === "hidden" || importChecks >= 16)
      return;
    importTimer = window.setTimeout(
      async () => {
        importTimer = undefined;
        if (disposed || document.visibilityState === "hidden" || record.failed || record.authFailed)
          return;
        if (gmail.loading || record.loading) return watchImport();
        importChecks++;
        const id = refreshId;
        await gmail.refresh();
        if (disposed || id !== refreshId || gmail.failed) return;
        // Read the record after the import commits, even when it found no payments.
        if (gmail.data?.connection?.status === "idle") await refresh(true, Date.now());
        else watchImport();
      },
      Math.min(5000 * 2 ** importChecks, 30000),
    );
  }
  async function refresh(retain = false, resumedAt?: number) {
    if (disposed) return;
    pause();
    const id = ++refreshId;
    const previousDay = today;
    now = resumedAt ?? Date.now();
    const changedDay = today !== previousDay;
    if (changedDay) {
      clearPayees();
      clearDetails();
    }
    await Promise.all([
      record.refresh(retain, recordPath),
      resumedAt !== undefined && gmail.loading ? undefined : gmail.refresh(),
    ]);
    if (disposed || id !== refreshId) return;
    if (!changedDay) {
      const name =
        resumedAt !== undefined && !record.authFailed && url().pathname === "/payee"
          ? url().searchParams.get("name")
          : null;
      clearPayees(name ? payeePath(name, today) : undefined);
    }
    updateUnseen();
    watchImport();
  }
  function clearDetails() {
    if (historyRevision === null) return;
    historyRevision = null;
    void details.refresh(false, null);
  }
  const denied = $derived(record.authFailed || details.authFailed || gmail.authFailed);
  const live: Live = {
    get preferences() {
      if (!record.data || denied) return;
      return "revision" in record.data
        ? { ...defaultPreferences, onboarded: record.data.preferences.onboarded }
        : record.data.preferences;
    },
    setPreferences: async (input) => {
      const preferences = await api.savePreferences(input);
      if (!disposed) await refresh();
      return preferences;
    },
    get suggestCategory() {
      return !denied && record.data?.merchantAvailable && !record.snapshot
        ? api.suggestCategory
        : undefined;
    },
    get ask() {
      return !denied && record.data?.agentAvailable && !record.snapshot
        ? { mode: record.data.askMode ?? "off", send: api.ask, conversations: api.conversations }
        : undefined;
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
      if (denied || record.data === null) return null;
      if (record.data && "revision" in record.data) return undefined;
      return record.data?.data;
    },
    get home() {
      return !denied &&
        record.data &&
        "revision" in record.data &&
        recordPath.startsWith("home?") &&
        record.data.today === today
        ? record.data.data
        : undefined;
    },
    get history() {
      if (denied) return null;
      return live.home && historyRevision ? details.data : undefined;
    },
    get historyStale() {
      return (
        !!live.home &&
        !!record.data &&
        "revision" in record.data &&
        historyRevision !== record.data.revision
      );
    },
    requestHistory() {
      if (disposed || denied || !record.data || !("revision" in record.data)) return;
      if (historyRevision !== record.data.revision) {
        historyRevision = record.data.revision;
        void details.refresh(false, historyPath);
      } else if (details.failed) void details.refresh(false, historyPath);
    },
    get trends() {
      if (denied || record.data === null) return null;
      return record.data && "trends" in record.data ? record.data.trends : undefined;
    },
    get failedToday() {
      return record.data?.failedToday;
    },
    get unreadReceipts() {
      return record.data && "unreadReceipts" in record.data
        ? record.data.unreadReceipts
        : undefined;
    },
    get unseen() {
      return unseen;
    },
    markSeen(id) {
      if (unseen.has(id)) unseen = new Set([...unseen].filter((item) => item !== id));
    },
    usePayee(name, date) {
      void revision;
      if (disposed || denied || !name.trim() || name.length > 200) return null;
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
    setPayeeGroup: async (counterparty, group, onlyUnassigned) => {
      const result = await api.setPayeeGroup(counterparty, group, onlyUnassigned);
      if (!disposed) await refresh();
      return result?.id;
    },
    undoCorrection: async (id) => {
      await api.undoCorrection(id);
      if (!disposed) await refresh();
    },
    endRepeatingPayment: async (payment) => {
      await api.endRepeatingPayment(payment);
      if (!disposed) await refresh();
    },
    gmail: {
      get status() {
        return denied ? null : gmail.data;
      },
      connect: api.connectGmail,
      setReceiptAi: async (revision, enabled) => {
        await api.setReceiptAi(revision, enabled);
        if (!disposed) {
          await refresh();
          if (gmail.failed || gmail.data?.connection?.receiptAi?.enabled !== enabled)
            throw new Error("Refresh Gmail.");
        }
      },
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
      if (disposed) return;
      if (!recordPath.startsWith("home?")) clearDetails();
      record.select(recordPath);
      updateUnseen();
    },
    pause,
    resume(at: number, hiddenAt?: number) {
      if (disposed || denied) return;
      const elapsed = Math.max(0, at - now);
      const stale =
        elapsed >= refreshInterval || (hiddenAt !== undefined && at - hiddenAt >= refreshInterval);
      const polling =
        hiddenAt === undefined &&
        !gmail.failed &&
        !record.failed &&
        gmail.data?.connection?.status === "importing" &&
        importChecks < 16;
      if (today !== jakartaDate(at) || (stale && !polling && !record.loading && !gmail.loading)) {
        void refresh(true, at).then(() => {
          if (hiddenAt !== undefined) void syncOnOpen();
        });
      } else if (!gmail.loading) watchImport();
      return stale ? refreshInterval : refreshInterval - elapsed;
    },
    mount() {
      mounted = true;
      void record.mount();
      if (!record.authFailed) {
        void gmail.mount().then(() => {
          watchImport();
          void syncOnOpen();
        });
        for (const resource of payees.values()) void resource.mount();
        for (const path of requestedPayees) ensurePayee(path);
        void readPush().catch(() => {});
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pause();
      record.dispose();
      details.dispose();
      gmail.dispose();
      clearPayees();
      known.clear();
      unseen = new Set();
    },
  };
}
