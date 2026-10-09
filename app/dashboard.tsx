"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import { groups } from "../convex/groups";
import { MonthView } from "./month-view";
import { TrendsView } from "./trends-view";
import { PayeeView } from "./payee-view";
import { jakartaDate, monthQueryArgs, shownMonth } from "./month";

function RelativeTime({ timestamp }: { timestamp: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000));
  const label =
    minutes < 1
      ? "just now"
      : new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(
          minutes < 60
            ? -minutes
            : minutes < 1440
              ? -Math.floor(minutes / 60)
              : -Math.floor(minutes / 1440),
          minutes < 60 ? "minute" : minutes < 1440 ? "hour" : "day",
        );
  return (
    <time dateTime={new Date(timestamp).toISOString()} suppressHydrationWarning>
      {label}
    </time>
  );
}

function OwnerView() {
  const params = useSearchParams();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const today = jakartaDate(now);
  const month = shownMonth(params.get("month"), today.slice(0, 7));
  const spending = useQuery(api.spending.month, monthQueryArgs(month, today));
  const setPayeeGroup = useMutation(api.spending.setPayeeGroup);
  const endRepeatingPayment = useMutation(api.spending.endRepeatingPayment);
  const emails = useQuery(api.inboundEmails.recent);
  const latest = useQuery(api.inboundEmails.latestReceivedAt);
  useEffect(() => {
    if (params.get("month") === month) return;
    const url = new URL(window.location.href);
    url.searchParams.set("month", month);
    window.history.replaceState(null, "", url);
  }, [params, month]);
  return (
    <>
      <MonthView
        data={spending}
        month={month}
        today={today}
        groupChoices={groups}
        onChangeMonth={(next) => {
          const url = new URL(window.location.href);
          url.searchParams.set("month", next);
          window.history.pushState(null, "", url);
        }}
        onSetPayeeGroup={(counterparty, group) => setPayeeGroup({ counterparty, group })}
        onEndRepeatingPayment={(payment) => endRepeatingPayment(payment)}
      />
      <details className="panel bank-emails">
        <summary>
          <span>Bank emails</span>
          <span className="muted">
            Last email:{" "}
            {latest === undefined ? (
              "loading…"
            ) : latest === null ? (
              "none yet"
            ) : (
              <RelativeTime timestamp={latest} />
            )}
          </span>
        </summary>
        <div className="panel-heading">
          <h2>Bank emails</h2>
          <span className="muted">Latest 50</span>
        </div>
        {emails === undefined ? (
          <p className="empty" role="status">
            Loading bank emails…
          </p>
        ) : emails.length === 0 ? (
          <div className="empty">
            <span className="empty-symbol" aria-hidden="true">
              ✉
            </span>
            <h3>Waiting for your first email.</h3>
            <p>Connect Gmail to bring your bank emails here.</p>
          </div>
        ) : (
          <ul className="records">
            {emails.map((email) => (
              <li className="email-row" key={email._id}>
                <div className="email-top">
                  <h3>{email.subject || "(No subject)"}</h3>
                  <span className={`status ${email.parse.status}`}>
                    {
                      {
                        parsed: "Read",
                        grabReceipt: "Read",
                        unrecognized: "Not read yet",
                        failed: "Couldn't read",
                      }[email.parse.status]
                    }
                  </span>
                </div>
                <p className="muted sender">{email.from}</p>
                <p className="muted">
                  <RelativeTime timestamp={email.receivedAt} />
                </p>
                {email.parse.status === "failed" && <p className="failure">{email.parse.reason}</p>}
              </li>
            ))}
          </ul>
        )}
      </details>
    </>
  );
}

function OwnerTrendsView() {
  const params = useSearchParams();
  const [today, setToday] = useState(() => jakartaDate(Date.now()));
  useEffect(() => {
    const timer = setInterval(() => setToday(jakartaDate(Date.now())), 60_000);
    return () => clearInterval(timer);
  }, []);
  const trends = useQuery(api.spending.trends, { today });
  return (
    <TrendsView data={trends} returnMonth={shownMonth(params.get("month"), today.slice(0, 7))} />
  );
}

function OwnerPayeeView() {
  const params = useSearchParams();
  const [today, setToday] = useState(() => jakartaDate(Date.now()));
  useEffect(() => {
    const timer = setInterval(() => setToday(jakartaDate(Date.now())), 60_000);
    return () => clearInterval(timer);
  }, []);
  const name = params.get("name");
  const validName = name !== null && name.trim().length > 0 && name.length <= 200;
  const payee = useQuery(api.spending.payee, validName ? { name, today } : "skip");
  const setPayeeGroup = useMutation(api.spending.setPayeeGroup);
  return (
    <PayeeView
      key={name}
      data={validName ? payee : null}
      returnMonth={shownMonth(params.get("month"), today.slice(0, 7))}
      onSetPayeeGroup={(counterparty, group) => setPayeeGroup({ counterparty, group })}
    />
  );
}

export function Dashboard({
  workosUserId,
  view = "month",
}: {
  workosUserId: string;
  view?: "month" | "trends" | "payee";
}) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const owner = useQuery(api.owner.get, isAuthenticated ? {} : "skip");
  return (
    <main className="shell dashboard">
      <header className="brand">
        <span className="wordmark">
          fud<span>.</span>
        </span>
        <a className="text-button" href="/sign-out">
          Sign out
        </a>
      </header>
      {isLoading || (isAuthenticated && owner === undefined) ? (
        <p className="empty" role="status">
          Opening your record…
        </p>
      ) : !isAuthenticated ? (
        <div className="notice">
          <h1>We couldn&apos;t check your sign-in.</h1>
          <p>Sign out and try again.</p>
        </div>
      ) : owner === null ? (
        <div className="notice">
          <h1>This fud belongs to someone else.</h1>
          <p>Your sign-in ID:</p>
          <code>{workosUserId}</code>
        </div>
      ) : (
        <Suspense
          fallback={
            <p className="empty" role="status">
              {view === "trends"
                ? "Opening trends…"
                : view === "payee"
                  ? "Opening this payee…"
                  : "Opening this month…"}
            </p>
          }
        >
          {view === "trends" ? (
            <OwnerTrendsView />
          ) : view === "payee" ? (
            <OwnerPayeeView />
          ) : (
            <OwnerView />
          )}
        </Suspense>
      )}
    </main>
  );
}
