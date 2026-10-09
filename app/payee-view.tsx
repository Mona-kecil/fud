"use client";

import Link from "next/link";
import { useEffect, useId, useRef } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../convex/_generated/api";
import { groups, type GroupId } from "../convex/groups";
import {
  dayLabel,
  displayName,
  jakartaDate,
  monthLabel,
  payeesFor,
  transactionName,
} from "./month";
import { formatAmount, netAmount } from "./money";
import { PayeeGroupSheet, SaveErrors, usePayeeGroups } from "./month-view";

export type PayeeData = NonNullable<FunctionReturnType<typeof api.spending.payee>>;

function paymentDate(date: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  }).format(new Date(`${date}T00:00:00+07:00`));
}

export function PayeeView({
  data,
  returnMonth,
  onSetPayeeGroup,
}: {
  data: PayeeData | null | undefined;
  returnMonth: string;
  onSetPayeeGroup: (counterparty: string, group: GroupId | null) => Promise<unknown>;
}) {
  const id = useId();
  const payees = data
    ? [
        payeesFor(data.transactions)[0] ?? {
          name: data.name,
          counterparty: data.counterparty,
          amountMinor: data.spentMinor,
          otherAmounts: [],
          group: data.group,
        },
      ]
    : [];
  const { sheet, close, start, save } = usePayeeGroups(payees, onSetPayeeGroup);
  const chartScroll = useRef<HTMLDivElement>(null);
  const lastMonth = data?.months.at(-1)?.month;
  useEffect(() => {
    const chart = chartScroll.current;
    if (chart) chart.scrollLeft = chart.scrollWidth - chart.clientWidth;
  }, [lastMonth]);
  const months = new Map<string, NonNullable<typeof data>["transactions"]>();
  for (const transaction of data?.transactions ?? []) {
    const month = jakartaDate(transaction.occurredAt).slice(0, 7);
    const rows = months.get(month) ?? [];
    rows.push(transaction);
    months.set(month, rows);
  }
  const positive = Math.max(0, ...(data?.months.map(({ amountMinor }) => amountMinor) ?? []));
  const negative = Math.max(0, ...(data?.months.map(({ amountMinor }) => -amountMinor) ?? []));
  const unit = 144 / (positive + negative || 1);
  const zero = positive + negative === 0 ? 152 : 8 + positive * unit;
  const groupLabel = groups.find(({ id }) => id === data?.group)?.label ?? "Not grouped";

  return (
    <div className="payee-view">
      <nav aria-label="Return to spending month">
        <Link className="text-button" href={`/?month=${returnMonth}`}>
          <span aria-hidden="true">‹</span> {monthLabel(returnMonth)}
        </Link>
      </nav>
      {data === undefined ? (
        <p className="empty" role="status">
          Loading this payee…
        </p>
      ) : data === null ? (
        <p className="empty">This record is unavailable.</p>
      ) : (
        <>
          <h1>{displayName(data.counterparty) || "No name provided"}</h1>
          <div className="payee-group">
            <span>{groupLabel}</span>
            {payees.length > 0 && (
              <button type="button" className="text-button" onClick={() => start(payees, true)}>
                Change
              </button>
            )}
          </div>
          <section className="payee-summary" aria-labelledby={`${id}-stats`}>
            <h2 id={`${id}-stats`}>{data.group === "own" ? "IDR net · not counted" : "Spent"}</h2>
            <p className="spent-amount">{netAmount(data.spentMinor)}</p>
            <dl className="payee-stats">
              <div>
                <dt>Payments</dt>
                <dd>{data.count}</dd>
              </div>
              <div>
                <dt>Average IDR debit</dt>
                <dd>{data.averageDebitMinor === null ? "—" : netAmount(data.averageDebitMinor)}</dd>
              </div>
              <div>
                <dt>First payment</dt>
                <dd>
                  {data.firstDate === null ? (
                    "—"
                  ) : (
                    <time dateTime={data.firstDate}>{paymentDate(data.firstDate)}</time>
                  )}
                </dd>
              </div>
              <div>
                <dt>Latest payment</dt>
                <dd>
                  {data.latestDate === null ? (
                    "—"
                  ) : (
                    <time dateTime={data.latestDate}>{paymentDate(data.latestDate)}</time>
                  )}
                </dd>
              </div>
            </dl>
          </section>
          {data.months.length > 0 && (
            <section className="payee-months" aria-labelledby={`${id}-months`}>
              <h2 id={`${id}-months`}>IDR net across months</h2>
              <div className="trends-chart-scroll" ref={chartScroll}>
                <ul className="trends-chart" aria-label="Monthly Payee IDR net">
                  {data.months.map(({ month, amountMinor }) => (
                    <li key={month}>
                      <Link
                        className="trend-month"
                        href={`/?month=${month}`}
                        aria-label={`${monthLabel(month)}: ${netAmount(amountMinor)}`}
                      >
                        <svg viewBox="0 0 44 160" aria-hidden="true">
                          <line className="pace-baseline" x1="0" x2="44" y1={zero} y2={zero} />
                          <rect
                            className="trend-everyday"
                            x="8"
                            y={amountMinor >= 0 ? zero - amountMinor * unit : zero}
                            width="28"
                            height={Math.abs(amountMinor) * unit}
                          />
                        </svg>
                        <span className="trend-month-label">
                          {new Intl.DateTimeFormat("en-GB", {
                            month: "short",
                            timeZone: "Asia/Jakarta",
                          }).format(new Date(`${month}-01T00:00:00+07:00`))}
                          <span>{month.slice(0, 4)}</span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
              <p className="muted">This month through {dayLabel(data.today, false)}.</p>
            </section>
          )}
          <section className="payee-transactions day-list" aria-label="All Payee Transactions">
            {months.size === 0 ? (
              <p className="empty">No transactions for this payee.</p>
            ) : (
              [...months].map(([month, transactions]) => (
                <section className="day" key={month} aria-labelledby={`${id}-${month}`}>
                  <div className="day-heading">
                    <h2 id={`${id}-${month}`}>
                      <Link href={`/?month=${month}`}>{monthLabel(month)}</Link>
                    </h2>
                  </div>
                  <ul className="records">
                    {transactions.map((transaction) => (
                      <li key={transaction._id}>
                        <div className="transaction-row">
                          <span className="record-copy">
                            <span className="payee-name">{transactionName(transaction)}</span>
                            <time
                              className="muted"
                              dateTime={new Date(transaction.occurredAt).toISOString()}
                            >
                              {dayLabel(jakartaDate(transaction.occurredAt), false)} ·{" "}
                              {new Intl.DateTimeFormat("en-GB", {
                                hour: "2-digit",
                                minute: "2-digit",
                                timeZone: "Asia/Jakarta",
                              }).format(transaction.occurredAt)}
                            </time>
                          </span>
                          <span className={`amount ${transaction.direction}`}>
                            {formatAmount(transaction)}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))
            )}
          </section>
        </>
      )}
      {!sheet.open && (
        <SaveErrors
          errors={sheet.errors}
          onRetry={(error) => save(error.name, error.group, false)}
        />
      )}
      {sheet.open && (
        <PayeeGroupSheet
          sheet={sheet}
          groupChoices={groups}
          amountPeriod="all time"
          suggestions={
            data?.suggestedGroup ? [{ name: data.name, group: data.suggestedGroup }] : []
          }
          onClose={close}
          onSave={save}
        />
      )}
    </div>
  );
}
