"use client";

import { useEffect, useState } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import type { Doc } from "../convex/_generated/dataModel";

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

function formatAmount(transaction: Doc<"transactions">) {
  // IDR still has two minor-unit digits when we hide decimals on screen.
  const minorDigits =
    new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: transaction.currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  const formatter = new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: transaction.currency,
    ...(transaction.currency === "IDR"
      ? { minimumFractionDigits: 0, maximumFractionDigits: 0 }
      : {}),
  });
  return (
    (transaction.direction === "debit" ? "−" : "+") +
    formatter.format(transaction.amountMinor / 10 ** minorDigits)
  );
}

function OwnerView() {
  const transactions = useQuery(api.transactions.recent);
  const emails = useQuery(api.inboundEmails.recent);
  const latest = useQuery(api.inboundEmails.latestReceivedAt);
  return (
    <>
      <div className="dashboard-intro">
        <p className="eyebrow">Your record</p>
        <h1>Money, in view.</h1>
        <p className="muted last-received">
          Last email received:{" "}
          {latest === undefined ? (
            "loading…"
          ) : latest === null ? (
            "none yet"
          ) : (
            <RelativeTime timestamp={latest} />
          )}
        </p>
      </div>
      <div className="dashboard-grid">
        <section className="panel" aria-labelledby="transactions-heading">
          <div className="panel-heading">
            <h2 id="transactions-heading">Transactions</h2>
            <span className="muted">Recent</span>
          </div>
          {transactions === undefined ? (
            <p className="empty" role="status">
              Loading transactions…
            </p>
          ) : transactions.length === 0 ? (
            <div className="empty">
              <span className="empty-symbol" aria-hidden="true">
                ↗
              </span>
              <h3>Your first transaction starts here.</h3>
              <p>When fud reads a bank email, the transaction shows up here.</p>
            </div>
          ) : (
            <ul className="records">
              {transactions.map((transaction) => (
                <li key={transaction._id} className="transaction-row">
                  <span className="direction" aria-hidden="true">
                    {transaction.direction === "debit" ? "↗" : "↙"}
                  </span>
                  <div className="record-copy">
                    <h3>{transaction.counterparty || "No name provided"}</h3>
                    <time
                      className="muted"
                      dateTime={new Date(transaction.occurredAt).toISOString()}
                    >
                      {new Intl.DateTimeFormat("en", {
                        dateStyle: "medium",
                        timeZone: "Asia/Jakarta",
                      }).format(transaction.occurredAt)}
                    </time>
                  </div>
                  <span className={`amount ${transaction.direction}`}>
                    {formatAmount(transaction)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="panel" aria-labelledby="emails-heading">
          <div className="panel-heading">
            <h2 id="emails-heading">Bank emails</h2>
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
                        { parsed: "Read", unrecognized: "Not read yet", failed: "Couldn't read" }[
                          email.parse.status
                        ]
                      }
                    </span>
                  </div>
                  <p className="muted sender">{email.from}</p>
                  <p className="muted">
                    <RelativeTime timestamp={email.receivedAt} />
                  </p>
                  {email.parse.status === "failed" && (
                    <p className="failure">{email.parse.reason}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}

export function Dashboard({ workosUserId }: { workosUserId: string }) {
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
        <OwnerView />
      )}
    </main>
  );
}
