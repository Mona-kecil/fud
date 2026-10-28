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

const Revision = createContext(0);

function useResource<T>(path: string | null, revision: number) {
  const [result, setResult] = useState<{
    path: string | null;
    revision: number;
    data: T | null;
    failed: boolean;
  }>();
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [cache, setCache] = useState({ revision, data: new Map<string, T>() });
  const cached = useRef(cache.data);
  const cacheRevision = useRef(revision);
  const request = useRef(0);
  const load = useCallback(
    (fallback?: T) => {
      const attempt = ++request.current;
      if (path === null) return Promise.resolve();
      const finish = (data: T | null, failed = false) => {
        if (request.current !== attempt || cacheRevision.current !== revision) return;
        if (data !== null) {
          cached.current = new Map(cached.current).set(path, data);
          setCache({ revision, data: cached.current });
        }
        setResult({ path, revision, data, failed });
        setRefreshing(null);
      };
      return read<T>(path).then(finish, (error: unknown) =>
        finish(error instanceof ReadTransportError ? (fallback ?? null) : null, true),
      );
    },
    [path, revision],
  );
  const active = useRef({ path, revision, load });
  useLayoutEffect(() => {
    active.current = { path, revision, load };
  }, [path, revision, load]);
  const refresh = useCallback((retain = false) => {
    const { path, revision, load } = active.current;
    const previous = path === null ? undefined : cached.current.get(path);
    if (previous !== undefined) setResult({ path, revision, data: previous, failed: false });
    cached.current = new Map();
    setCache({ revision, data: cached.current });
    setRefreshing(path);
    return load(retain ? previous : undefined);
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
    void load();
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

function OwnerNota({ initialView }: { initialView?: string }) {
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
  const record = useResource<RecordData>(`dashboard?${new URLSearchParams({ month, today })}`, 0);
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
  const ids = useMemo(() => record.data?.data.transactions.map(({ _id }) => _id), [record.data]);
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

export function Dashboard({ initialView }: { initialView?: string }) {
  return (
    <Suspense>
      <OwnerNota initialView={initialView} />
    </Suspense>
  );
}
