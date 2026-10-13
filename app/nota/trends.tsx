"use client";

import { useState } from "react";
import { formatUnsignedAmount, netAmount } from "../money";
import { dayLabel, daysInMonth, monthLabel, type TrendsData } from "../month";
import { standing } from "../standing";
import { cx, groupLabel, useNota } from "./context";
import { Rolling, Slip, SlipHead } from "./paper";
import { AgainstRow } from "./where";
import styles from "./nota.module.css";

function median(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function Lead({ trends }: { trends: TrendsData }) {
  // A Group with no usual has nothing to run above, so only real usuals compete for the lead.
  const ranked = trends.groups
    .flatMap((row) =>
      row.usualMinor === null
        ? []
        : [
            {
              ...row,
              usualMinor: row.usualMinor,
              gap: row.amountMinor - Math.max(0, row.usualMinor),
            },
          ],
    )
    .sort((a, b) => b.gap - a.gap);
  const lead = ranked[0];
  if (!lead) return <p className={styles.answer}>No usual yet. Trends needs three past months.</p>;
  const by = dayLabel(trends.today, false);
  const { text, level } = standing(lead.amountMinor, lead.usualMinor);
  if (lead.gap <= 0 || text === "At usual") {
    const fresh = trends.groups.some(
      ({ usualMinor, amountMinor }) => usualMinor === null && amountMinor > 0,
    );
    return (
      <p className={styles.answer}>
        {fresh
          ? "Every Group with a usual runs at or under it"
          : "Every Group runs at or under usual"}{" "}
        by {by}.
      </p>
    );
  }
  if (lead.usualMinor <= 0) {
    return (
      <>
        <p className={styles.answer}>
          {groupLabel(lead.group)} has <Rolling value={lead.amountMinor} /> by {by}.
        </p>
        <p className={styles.lead}>It usually has nothing by now.</p>
      </>
    );
  }
  return (
    <>
      <p className={styles.answer}>
        {groupLabel(lead.group)} runs{" "}
        <span className={styles.level} data-level={level ?? undefined}>
          <Rolling value={lead.gap} />
        </span>{" "}
        above usual.
      </p>
      <p className={styles.lead}>
        <strong className={styles.num}>{netAmount(lead.amountMinor)}</strong> by {by}, against a
        usual <strong className={styles.num}>{formatUnsignedAmount(lead.usualMinor)}</strong>.
      </p>
    </>
  );
}

function MonthsSlip({ trends, usual }: { trends: TrendsData; usual: number | null }) {
  const { showMonth } = useNota();
  const { months } = trends;
  const [picked, setPicked] = useState(months.length - 1);
  const chosen = months[Math.min(picked, months.length - 1)];
  const top = Math.max(1, usual ?? 0, ...months.map(({ spentMinor }) => spentMinor));
  if (!chosen) return null;
  return (
    <Slip>
      <SlipHead title="Spent each month" meta="tap a month" />
      <div className={styles.monthBars} role="group" aria-label="Months" data-noswipe="">
        {usual !== null && (
          <span
            className={styles.usualLine}
            style={{ bottom: `calc(24px + (100% - 24px) * ${usual / top})` }}
          >
            <span>usual</span>
          </span>
        )}
        {months.map((month, index) => (
          <button
            key={month.month}
            className={cx(styles.barCol, index === picked && styles.barPicked)}
            aria-pressed={index === picked}
            aria-label={`${monthLabel(month.month)}${month.partial ? " so far" : ""}: ${netAmount(month.spentMinor)}`}
            onClick={() => setPicked(index)}
          >
            <span className={styles.stackTrack}>
              <span
                className={cx(styles.stackBar, month.partial && styles.barPartial)}
                style={{ height: `${(Math.max(0, month.spentMinor) / top) * 100}%` }}
              >
                <span
                  className={styles.stackTop}
                  style={{ flexGrow: Math.max(0, month.bigMinor) }}
                />
                <span
                  className={styles.stackBottom}
                  style={{ flexGrow: Math.max(0, month.everydayMinor) }}
                />
              </span>
            </span>
            <span className={styles.barLabel}>{monthLabel(month.month, false).slice(0, 3)}</span>
          </button>
        ))}
      </div>
      <div className={styles.barReadout} aria-live="polite">
        <div className={styles.line}>
          <span className={styles.name}>
            {monthLabel(chosen.month)}
            {chosen.partial ? ` to ${dayLabel(trends.today, false)}` : ""}
          </span>
          <span className={styles.leader} />
          <Rolling value={chosen.spentMinor} className={styles.amount} />
        </div>
        <p className={styles.paceKeys}>
          <span>
            <span className={styles.keyBlock} aria-hidden="true" />
            Everyday <b className={styles.num}>{netAmount(chosen.everydayMinor)}</b>
          </span>
          <span>
            <span className={cx(styles.keyBlock, styles.keyHatch)} aria-hidden="true" />
            Big <b className={styles.num}>{netAmount(chosen.bigMinor)}</b>
          </span>
        </p>
        <div className={styles.line} style={{ alignItems: "center", marginTop: 2 }}>
          <span className={styles.rowSub}>
            {usual === null ? (
              "No usual month yet"
            ) : (
              <>
                <span className={styles.keyDash} aria-hidden="true" />
                Usual month <span className={styles.num}>{formatUnsignedAmount(usual)}</span>
              </>
            )}
          </span>
          <span className={styles.leader} style={{ visibility: "hidden" }} />
          <button className={styles.chip} onClick={() => showMonth(chosen.month)}>
            Open {monthLabel(chosen.month, false)}
          </button>
        </div>
      </div>
    </Slip>
  );
}

function AgainstSlip({ trends }: { trends: TrendsData }) {
  const { live, showMonth } = useNota();
  const partial = Number(trends.today.slice(8, 10)) < daysInMonth(trends.today.slice(0, 7));
  const by = dayLabel(trends.today, false);
  const rows = [...trends.groups].sort((a, b) => {
    if (a.group === null || b.group === null) return a.group === null ? 1 : -1;
    const gap = (row: typeof a) =>
      row.usualMinor === null ? -Infinity : row.amountMinor - row.usualMinor;
    return gap(b) - gap(a);
  });
  const top = Math.max(
    1,
    ...rows.flatMap(({ amountMinor, usualMinor }) => [amountMinor, usualMinor ?? 0]),
  );
  return (
    <Slip>
      <SlipHead title="Groups against usual" meta={partial ? `by ${by}` : undefined} />
      {rows.length === 0 && <p className={styles.empty}>No IDR spending in these months.</p>}
      {rows.map((row) => {
        const peak = Math.max(1, ...row.months);
        return (
          <AgainstRow
            key={row.group ?? "none"}
            row={row}
            top={top}
            usualLabel={partial ? `Usual by ${by}` : "Usual"}
            onClick={() => showMonth(live.currentMonth, row.group)}
          >
            <span className={styles.spark} aria-hidden="true">
              {row.months.map((amount, index) => (
                <span
                  key={trends.months[index].month}
                  className={cx(styles.sparkBar, trends.months[index].partial && styles.barPartial)}
                  style={{ height: `${(Math.max(0, amount) / peak) * 100}%` }}
                />
              ))}
            </span>
            <span className={styles.srOnly}>
              {`Each month: ${trends.months.map(({ month, partial }, index) => `${monthLabel(month)}${partial ? " so far" : ""} ${netAmount(row.months[index])}`).join("; ")}`}
            </span>
          </AgainstRow>
        );
      })}
    </Slip>
  );
}

export function Trends() {
  const { live } = useNota();
  const { trends } = live;
  if (trends === undefined) {
    return (
      <>
        <h1 className={styles.screenTitle}>Trends</h1>
        <p className={styles.lead} role="status">
          Loading Trends…
        </p>
      </>
    );
  }
  if (trends === null || trends.months.length === 0) {
    return (
      <>
        <h1 className={styles.screenTitle}>Trends</h1>
        <p className={styles.lead}>
          {trends === null ? "This record is unavailable." : "No Transactions yet."}
        </p>
      </>
    );
  }
  const usual = median(
    trends.months.filter(({ partial }) => !partial).map(({ spentMinor }) => spentMinor),
  );
  return (
    <>
      <h1 className={styles.screenTitle}>Trends</h1>
      <Lead trends={trends} />
      <MonthsSlip trends={trends} usual={usual} />
      <AgainstSlip trends={trends} />
    </>
  );
}
