"use client";

import {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";
import type { GmailStatus } from "../domain/gmail";
import { jakartaDate, shownMonth } from "./month";
import {
  connectGmail,
  disconnectGmail,
  endRepeatingPayment,
  importGmail,
  ownsPushSubscription,
  read,
  ReadAuthError,
  ReadServerError,
  ReadTransportError,
  setPayeeGroup,
  savePreferences,
  subscribe,
  unsubscribe,
  type RecordData,
} from "./data";
import type { Live, PayeeData } from "./nota/context";
import { Nota } from "./nota/nota";
import { readPushState } from "./push-control";
import { clearSnapshots, generationKey, readSnapshot, saveSnapshot } from "./snapshot";

const Revision = createContext(0);

function useResource<T>(
  path: string | null,
  revision: number,
  snapshot?: {
    read: (path: string) => Promise<T | undefined>;
    save: (path: string, data: T) => Promise<void>;
  },
) {
  const [result, setResult] = useState<{
    path: string | null;
    revision: number;
    data: T | null;
    failed: boolean;
    snapshot?: boolean;
  }>();
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [cache, setCache] = useState({ revision, data: new Map<string, T>() });
  const cached = useRef(cache.data);
  const cacheRevision = useRef(revision);
  const request = useRef(0);
  const load = useCallback(
    (fallback?: T, restore = false) => {
      const attempt = ++request.current;
      if (path === null) return Promise.resolve();
      setRefreshing(path);
      let settled = false;
      const saved =
        restore && snapshot
          ? snapshot.read(path).catch(() => undefined)
          : Promise.resolve(undefined);
      void saved.then((data) => {
        if (
          data === undefined ||
          settled ||
          request.current !== attempt ||
          cacheRevision.current !== revision
        )
          return;
        setResult({ path, revision, data, failed: false, snapshot: true });
      });
      const finish = (data: T | null, failed = false) => {
        settled = true;
        if (request.current !== attempt || cacheRevision.current !== revision) return;
        if (data !== null && !failed) {
          cached.current = new Map(cached.current).set(path, data);
          setCache({ revision, data: cached.current });
        }
        setResult({ path, revision, data, failed, snapshot: failed });
        setRefreshing(null);
      };
      return read<T>(path).then(
        (data) => {
          if (request.current === attempt && cacheRevision.current === revision && snapshot)
            void snapshot.save(path, data).catch(() => {});
          finish(data);
        },
        async (error: unknown) => {
          if (error instanceof ReadAuthError) {
            if (snapshot) void clearSnapshots().catch(() => {});
            return finish(null, true);
          }
          if (
            !(error instanceof ReadTransportError) &&
            !(snapshot && error instanceof ReadServerError)
          )
            return finish(null, true);
          finish(fallback ?? (await saved) ?? null, true);
        },
      );
    },
    [path, revision, snapshot],
  );
  const active = useRef({ path, revision, load, result });
  useLayoutEffect(() => {
    active.current = { path, revision, load, result };
  }, [path, revision, load, result]);
  const refresh = useCallback((retain = false) => {
    const { path, revision, load, result } = active.current;
    const previous =
      path === null
        ? undefined
        : (cached.current.get(path) ??
          (result?.path === path && result.revision === revision
            ? (result.data ?? undefined)
            : undefined));
    const fromSnapshot =
      result?.path === path && result.revision === revision && result.snapshot === true;
    if (previous !== undefined)
      setResult({ path, revision, data: previous, failed: false, snapshot: fromSnapshot });
    cached.current = new Map();
    setCache({ revision, data: cached.current });
    setRefreshing(path);
    return load(retain || fromSnapshot ? previous : undefined);
  }, []);
  const cancel = useCallback(() => {
    request.current++;
  }, []);
  useEffect(() => {
    if (cacheRevision.current !== revision) {
      cached.current = new Map();
      cacheRevision.current = revision;
    }
    if (path !== null && cached.current.has(path)) return;
    void load(undefined, true);
    return cancel;
  }, [load, revision, cancel, path]);
  const data =
    path === null
      ? null
      : result?.path === path && result.revision === revision
        ? result.data
        : cache.revision === revision
          ? cache.data.get(path)
          : undefined;
  return {
    data,
    failed: result?.path === path && result.revision === revision && result.failed,
    loading: path !== null && (refreshing === path || data === undefined),
    snapshot: result?.path === path && result.revision === revision && result.snapshot === true,
    refresh,
  };
}

function usePayeeData(name: string, today: string) {
  const revision = useContext(Revision);
  const valid = name.trim().length > 0 && name.length <= 200;
  return useResource<PayeeData>(
    valid ? `payee?${new URLSearchParams({ name, today })}` : null,
    revision,
  ).data;
}

/** The first load records existing ids; later refreshes mark new Transactions. */
function useUnseen(month: string, ids: string[] | undefined) {
  const known = useRef(new Map<string, Set<string>>());
  const [unseen, setUnseen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!ids) return;
    const seen = known.current.get(month);
    if (!seen) {
      known.current.set(month, new Set(ids));
      return;
    }
    const fresh = ids.filter((id) => !seen.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) seen.add(id);
    setUnseen((current) => new Set([...current, ...fresh]));
  }, [month, ids]);
  const markSeen = useCallback(
    (id: string) =>
      setUnseen((current) => {
        if (!current.has(id)) return current;
        const next = new Set(current);
        next.delete(id);
        return next;
      }),
    [],
  );
  return { unseen, markSeen };
}

function OwnerNota({ initialView, owner }: { initialView?: string; owner?: string }) {
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === generationKey) window.location.reload();
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  const pushState = useRef<ReturnType<typeof readPushState> | null>(null);
  const readPush = useCallback(() => {
    pushState.current ??= readPushState(ownsPushSubscription).catch((error) => {
      pushState.current = null;
      throw error;
    });
    return pushState.current;
  }, []);
  useEffect(() => {
    // Revoke a prior Owner's browser endpoint even when Settings is never opened.
    void readPush().catch(() => {});
  }, [readPush]);
  const params = useSearchParams();
  const [now, setNow] = useState(() => Date.now());
  const [revision, setRevision] = useState(0);
  const today = jakartaDate(now);
  const currentMonth = today.slice(0, 7);
  const month = shownMonth(params.get("month"), currentMonth);
  const snapshot = useMemo(
    () =>
      owner
        ? {
            read: (path: string) => readSnapshot(owner, path),
            save: (path: string, data: RecordData) => saveSnapshot(owner, path, data),
          }
        : undefined,
    [owner],
  );
  const record = useResource<RecordData>(
    `dashboard?${new URLSearchParams({ month, today })}`,
    0,
    snapshot,
  );
  const gmail = useResource<GmailStatus>("gmail", 0);
  const refreshRecord = record.refresh;
  const refreshGmail = gmail.refresh;
  const refresh = useCallback(
    async (retainRecord = false) => {
      setNow(Date.now());
      await Promise.all([refreshRecord(retainRecord), refreshGmail()]);
      setRevision((value) => value + 1);
    },
    [refreshRecord, refreshGmail],
  );
  const ids = useMemo(
    () => (record.snapshot ? undefined : record.data?.data.transactions.map(({ _id }) => _id)),
    [record.data, record.snapshot],
  );
  const { unseen, markSeen } = useUnseen(month, ids);
  const live: Live = {
    preferences: record.data?.preferences,
    setPreferences: async (input) => {
      const preferences = await savePreferences(input);
      await refresh();
      return preferences;
    },
    alerts: {
      publicKey: record.data?.publicKey,
      readState: readPush,
      subscribe: async (subscription) => {
        await subscribe(subscription);
        pushState.current = null;
      },
      unsubscribe: async (subscription) => {
        await unsubscribe(subscription);
        pushState.current = null;
      },
    },
    now,
    today,
    month,
    currentMonth,
    data: record.data === null ? null : record.data?.data,
    trends: record.data === null ? null : record.data?.trends,
    emails: record.data === null ? null : record.data?.emails,
    latestEmailAt: record.data === null ? null : record.data?.latestEmailAt,
    usePayee: usePayeeData,
    unseen,
    markSeen,
    refresh: () => refresh(true),
    refreshing: record.loading || gmail.loading,
    refreshError: record.failed,
    setPayeeGroup: async (counterparty, group) => {
      await setPayeeGroup(counterparty, group);
      await refresh();
    },
    endRepeatingPayment: async (payment) => {
      await endRepeatingPayment(payment);
      await refresh();
    },
    gmail: {
      status: gmail.data,
      connect: connectGmail,
      import: async () => {
        await importGmail();
        await refresh();
      },
      disconnect: async () => {
        const result = await disconnectGmail();
        await refresh();
        return result;
      },
    },
  };
  return (
    <Revision.Provider value={revision}>
      <Nota live={live} initialView={initialView} />
    </Revision.Provider>
  );
}

export function Dashboard({ initialView, owner }: { initialView?: string; owner?: string }) {
  return (
    <Suspense>
      <OwnerNota initialView={initialView} owner={owner} />
    </Suspense>
  );
}
