"use client";

import {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";
import type { GmailStatus } from "../domain/gmail";
import { jakartaDate, shownMonth } from "./month";
import {
  connectGmail,
  disconnectGmail,
  endRepeatingPayment,
  importGmail,
  ownsPushSubscription,
  read,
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

function useResource<T>(path: string | null, revision: string | number) {
  const [result, setResult] = useState<{ path: string | null; data: T | null }>();
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const load = useCallback(() => {
    const attempt = ++request.current;
    if (path === null) return Promise.resolve();
    const finish = (data: T | null) => {
      if (request.current !== attempt) return;
      setResult({ path, data });
      setLoading(false);
    };
    return read<T>(path).then(finish, () => finish(null));
  }, [path]);
  const refresh = useCallback(() => {
    setLoading(true);
    return load();
  }, [load]);
  const cancel = useCallback(() => {
    request.current++;
  }, []);
  useEffect(() => {
    void load();
    return cancel;
  }, [load, revision, cancel]);
  const data = path === null ? null : result?.path === path ? result.data : undefined;
  return { data, loading: path !== null && (loading || data === undefined), refresh };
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
  const pathname = usePathname();
  const params = useSearchParams();
  const [now, setNow] = useState(() => Date.now());
  const [revision, setRevision] = useState(0);
  const today = jakartaDate(now);
  const currentMonth = today.slice(0, 7);
  const month = shownMonth(params.get("month"), currentMonth);
  const navigation = `${pathname}?${params}`;
  const record = useResource<RecordData>(
    `dashboard?${new URLSearchParams({ month, today })}`,
    navigation,
  );
  const gmail = useResource<GmailStatus>("gmail", navigation);
  const refreshRecord = record.refresh;
  const refreshGmail = gmail.refresh;
  const refresh = useCallback(async () => {
    setNow(Date.now());
    await Promise.all([refreshRecord(), refreshGmail()]);
    setRevision((value) => value + 1);
  }, [refreshRecord, refreshGmail]);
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
    refresh,
    refreshing: record.loading || gmail.loading,
    refreshError: record.data === null,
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
