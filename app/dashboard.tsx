"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import { jakartaDate, monthQueryArgs, shownMonth } from "./month";
import type { Live } from "./nota/context";
import { Nota } from "./nota/nota";
import { Slip } from "./nota/paper";
import styles from "./nota/nota.module.css";

function usePayeeData(name: string, today: string) {
  return useQuery(api.spending.payee, name ? { name, today } : "skip");
}

/**
 * Ids already on screen, per month. The first load of a month only records what is there;
 * an id that arrives after that is new.
 */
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
  const params = useSearchParams();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const today = jakartaDate(now);
  const currentMonth = today.slice(0, 7);
  const month = shownMonth(params.get("month"), currentMonth);
  const data = useQuery(api.spending.month, monthQueryArgs(month, today));
  const trends = useQuery(api.spending.trends, { today });
  const emails = useQuery(api.inboundEmails.recent);
  const latestEmailAt = useQuery(api.inboundEmails.latestReceivedAt);
  const setGroup = useMutation(api.spending.setPayeeGroup);
  const endRepeatingPayment = useMutation(api.spending.endRepeatingPayment);
  const publicKey = useQuery(api.pushSubscriptions.publicKey);
  const subscribe = useMutation(api.pushSubscriptions.subscribe);
  const unsubscribe = useMutation(api.pushSubscriptions.unsubscribe);
  const ids = useMemo(() => data?.transactions.map(({ _id }) => _id), [data]);
  const { unseen, markSeen } = useUnseen(month, ids);

  const live = useMemo<Live>(
    () => ({
      alerts: { publicKey, subscribe, unsubscribe },
      now,
      today,
      month,
      currentMonth,
      data,
      trends,
      emails,
      latestEmailAt,
      usePayee: usePayeeData,
      unseen,
      markSeen,
      setPayeeGroup: (counterparty, group) => setGroup({ counterparty, group }),
      endRepeatingPayment,
    }),
    [
      publicKey,
      subscribe,
      unsubscribe,
      now,
      today,
      month,
      currentMonth,
      data,
      trends,
      emails,
      latestEmailAt,
      unseen,
      markSeen,
      setGroup,
      endRepeatingPayment,
    ],
  );
  return <Nota live={live} initialView={initialView} />;
}

function Gate({ children }: { children: ReactNode }) {
  return (
    <main className={`${styles.theme} ${styles.root}`}>
      <div className={styles.gate}>
        <p className={styles.wordmark}>fud</p>
        <Slip>{children}</Slip>
        <p className={styles.signOut}>
          <a className={styles.chip} href="/sign-out">
            Sign out
          </a>
        </p>
      </div>
    </main>
  );
}

export function Dashboard({
  workosUserId,
  initialView,
}: {
  workosUserId: string;
  initialView?: string;
}) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const owner = useQuery(api.owner.get, isAuthenticated ? {} : "skip");
  if (isLoading || (isAuthenticated && owner === undefined)) {
    return (
      <Gate>
        <p className={styles.empty} role="status">
          Opening your record…
        </p>
      </Gate>
    );
  }
  if (!isAuthenticated) {
    return (
      <Gate>
        <h1 className={styles.slipTitle}>We couldn&apos;t check your sign-in.</h1>
        <p className={styles.empty}>Sign out and try again.</p>
      </Gate>
    );
  }
  if (owner === null) {
    return (
      <Gate>
        <h1 className={styles.slipTitle}>This fud belongs to someone else.</h1>
        <p className={styles.empty}>Your sign-in ID:</p>
        <code>{workosUserId}</code>
      </Gate>
    );
  }
  return (
    <Suspense
      fallback={
        <Gate>
          <p className={styles.empty} role="status">
            Opening your record…
          </p>
        </Gate>
      }
    >
      <OwnerNota initialView={initialView} />
    </Suspense>
  );
}
