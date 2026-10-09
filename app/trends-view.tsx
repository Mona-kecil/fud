"use client";

import Link from "next/link";
import { useEffect, useId, useRef, type CSSProperties } from "react";
import { groups } from "../convex/groups";
import { dayLabel, daysInMonth, monthLabel, type TrendsData } from "./month";
import { netAmount } from "./money";

const plotHeight = 160;
const inset = 8;

function barScale(values: readonly { everydayMinor: number; bigMinor: number }[]) {
  const positive = Math.max(
    0,
    ...values.map(
      ({ everydayMinor, bigMinor }) => Math.max(0, everydayMinor) + Math.max(0, bigMinor),
    ),
  );
  const negative = Math.max(
    0,
    ...values.map(
      ({ everydayMinor, bigMinor }) => -Math.min(0, everydayMinor) - Math.min(0, bigMinor),
    ),
  );
  const unit = (plotHeight - 2 * inset) / (positive + negative || 1);
  return { unit, zero: positive + negative === 0 ? plotHeight - inset : inset + positive * unit };
}

export function TrendsView({
  data,
  returnMonth,
}: {
  data: TrendsData | null | undefined;
  returnMonth: string;
}) {
  const id = useId();
  const chartScroll = useRef<HTMLDivElement>(null);
  const lastMonth = data?.months.at(-1)?.month;
  useEffect(() => {
    const chart = chartScroll.current;
    if (chart) chart.scrollLeft = chart.scrollWidth - chart.clientWidth;
  }, [lastMonth]);
  const scale = barScale(data?.months ?? []);
  const partial = data
    ? Number(data.today.slice(8, 10)) < daysInMonth(data.today.slice(0, 7))
    : false;
  const usualLabel = data && partial ? `Usual by ${dayLabel(data.today, false)}` : "Usual";
  return (
    <div className="trends-view">
      <nav aria-label="Return to spending month">
        <Link className="text-button" href={`/?month=${returnMonth}`}>
          <span aria-hidden="true">‹</span> {monthLabel(returnMonth)}
        </Link>
      </nav>
      <h1>Trends</h1>
      {data === undefined ? (
        <p className="empty" role="status">
          Loading trends…
        </p>
      ) : data === null ? (
        <p className="empty">This record is unavailable.</p>
      ) : data.months.length === 0 ? (
        <p className="empty">No transactions yet.</p>
      ) : (
        <>
          <section className="trends-months" aria-labelledby={`${id}-months`}>
            <h2 id={`${id}-months`}>Spent across months</h2>
            <p className="muted">
              {monthLabel(data.months[0].month)} – {monthLabel(data.today.slice(0, 7))}. This month
              through {dayLabel(data.today, false)}.
            </p>
            <div className="trends-legend" aria-hidden="true">
              <span>
                <i className="trend-everyday" />
                Everyday
              </span>
              <span>
                <i className="trend-big" />
                Big payments
              </span>
            </div>
            <div className="trends-chart-scroll" ref={chartScroll}>
              <ul className="trends-chart" aria-label="Monthly Spent">
                {data.months.map((month) => {
                  let positiveY = scale.zero;
                  let negativeY = scale.zero;
                  return (
                    <li key={month.month}>
                      <Link
                        className="trend-month"
                        href={`/?month=${month.month}`}
                        aria-label={`${monthLabel(month.month)}${month.partial ? " so far" : ""}: Everyday ${netAmount(month.everydayMinor)}, Big payments ${netAmount(month.bigMinor)}`}
                      >
                        <svg viewBox={`0 0 44 ${plotHeight}`} aria-hidden="true">
                          <line
                            className="pace-baseline"
                            x1="0"
                            x2="44"
                            y1={scale.zero}
                            y2={scale.zero}
                          />
                          {(["everydayMinor", "bigMinor"] as const).map((key) => {
                            const amount = month[key];
                            const height = Math.abs(amount) * scale.unit;
                            const y = amount >= 0 ? (positiveY -= height) : negativeY;
                            if (amount < 0) negativeY += height;
                            return (
                              <rect
                                key={key}
                                className={key === "everydayMinor" ? "trend-everyday" : "trend-big"}
                                x="8"
                                y={y}
                                width="28"
                                height={height}
                              />
                            );
                          })}
                        </svg>
                        <span className="trend-month-label">
                          {new Intl.DateTimeFormat("en-GB", {
                            month: "short",
                            timeZone: "Asia/Jakarta",
                          }).format(new Date(`${month.month}-01T00:00:00+07:00`))}
                          <span>{month.month.slice(0, 4)}</span>
                          {month.partial && <span className="trend-partial">so far</span>}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
            <p className="muted">Open a month to see its transactions.</p>
          </section>
          <section className="trends-groups" aria-labelledby={`${id}-groups`}>
            <h2 id={`${id}-groups`}>Spent by Group</h2>
            <p className="muted">
              {partial
                ? "This month so far · Usual is the median for the same days in up to six prior months with transactions."
                : "This month · Usual is the median of up to six prior months with transactions."}
            </p>
            {data.groups.length === 0 ? (
              <p className="empty">No IDR spending in these months.</p>
            ) : (
              <ul className="trend-group-rows">
                {data.groups.map((group) => {
                  const label = groups.find(({ id }) => id === group.group)?.label ?? "Not grouped";
                  const color = {
                    "--group-color": `var(--group-${group.group ?? "ungrouped"})`,
                  } as CSSProperties;
                  const scale = barScale(
                    group.months.map((amount) => ({ everydayMinor: amount, bigMinor: 0 })),
                  );
                  return (
                    <li className="trend-group-row" key={group.group ?? "ungrouped"} style={color}>
                      <div className="trend-group-heading">
                        <span
                          className="group-dot"
                          data-group={group.group ?? "ungrouped"}
                          aria-hidden="true"
                        />
                        <h3>{label}</h3>
                        <div className="trend-group-amounts">
                          <p>
                            <span className="sr-only">This month so far: </span>
                            {netAmount(group.amountMinor)}
                          </p>
                          {group.usualMinor !== null && (
                            <p className="muted">
                              {usualLabel} {netAmount(group.usualMinor)}
                            </p>
                          )}
                        </div>
                      </div>
                      <svg
                        className="trend-spark"
                        viewBox={`0 0 ${data.months.length * 24} ${plotHeight}`}
                        preserveAspectRatio="none"
                        role="img"
                        aria-label={`${label} monthly Spent: ${data.months.map((month, index) => `${monthLabel(month.month)}${month.partial ? " so far" : ""} ${netAmount(group.months[index])}`).join("; ")}`}
                      >
                        <line
                          className="pace-baseline"
                          x1="0"
                          x2={data.months.length * 24}
                          y1={scale.zero}
                          y2={scale.zero}
                        />
                        {group.months.map((amount, index) => (
                          <rect
                            key={data.months[index].month}
                            x={index * 24 + 4}
                            y={amount >= 0 ? scale.zero - amount * scale.unit : scale.zero}
                            width="16"
                            height={Math.abs(amount) * scale.unit}
                            fill="var(--group-color)"
                          />
                        ))}
                      </svg>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
