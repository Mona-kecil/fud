"use client";

import { useState } from "react";
import { formatUnsignedAmount, netAmount } from "../money";
import { dayLabel, daysInMonth, monthLabel, type TrendsData } from "../month";
import { standing, cx, groupLabel, useNota } from "./context";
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
  if (!lead)
    return <p className={styles.answer}>Pembanding tersedia setelah ada tiga bulan sebelumnya.</p>;
  const by = dayLabel(trends.today, false);
  const { text, level } = standing(lead.amountMinor, lead.usualMinor);
  if (lead.gap <= 0 || text === "Sesuai kebiasaan") {
    const fresh = trends.groups.some(
      ({ usualMinor, amountMinor }) => usualMinor === null && amountMinor > 0,
    );
    return (
      <p className={styles.answer}>
        {fresh
          ? "Kategori dengan pembanding tidak melebihi kebiasaan"
          : "Semua kategori tidak melebihi kebiasaan"}{" "}
        sampai {by}.
      </p>
    );
  }
  if (lead.usualMinor <= 0) {
    return (
      <>
        <p className={styles.answer}>
          {groupLabel(lead.group)} mencapai <Rolling value={lead.amountMinor} /> sampai {by}.
        </p>
        <p className={styles.lead}>Biasanya belum ada pengeluaran pada tanggal ini.</p>
      </>
    );
  }
  return (
    <>
      <p className={styles.answer}>
        {groupLabel(lead.group)} mencapai{" "}
        <span className={styles.level} data-level={level ?? undefined}>
          <Rolling value={lead.gap} />
        </span>{" "}
        di atas kebiasaan.
      </p>
      <p className={styles.lead}>
        <strong className={styles.num}>{netAmount(lead.amountMinor)}</strong> sampai {by}, biasanya{" "}
        <strong className={styles.num}>{formatUnsignedAmount(lead.usualMinor)}</strong>.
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
      <SlipHead title="Pengeluaran tiap bulan" />
      <div className={styles.monthBars} role="group" aria-label="Bulan" data-noswipe="">
        {usual !== null && (
          <span
            className={styles.usualLine}
            style={{ bottom: `calc(24px + (100% - 24px) * ${usual / top})` }}
          >
            <span>biasanya</span>
          </span>
        )}
        {months.map((month, index) => (
          <button
            key={month.month}
            className={cx(styles.barCol, index === picked && styles.barPicked)}
            aria-pressed={index === picked}
            aria-label={`${monthLabel(month.month)}${month.partial ? " sejauh ini" : ""}: ${netAmount(month.spentMinor)}`}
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
            {chosen.partial ? ` sampai ${dayLabel(trends.today, false)}` : ""}
          </span>
          <span className={styles.leader} />
          <Rolling value={chosen.spentMinor} className={styles.amount} />
        </div>
        <p className={styles.paceKeys}>
          <span>
            <span className={styles.keyBlock} aria-hidden="true" />
            Harian <b className={styles.num}>{netAmount(chosen.everydayMinor)}</b>
          </span>
          <span>
            <span className={cx(styles.keyBlock, styles.keyHatch)} aria-hidden="true" />
            Besar <b className={styles.num}>{netAmount(chosen.bigMinor)}</b>
          </span>
        </p>
        <div className={styles.line} style={{ alignItems: "center", marginTop: 2 }}>
          <span className={styles.rowSub}>
            {usual === null ? (
              "Belum ada pembanding bulanan"
            ) : (
              <>
                <span className={styles.keyDash} aria-hidden="true" />
                Biasanya sebulan <span className={styles.num}>{formatUnsignedAmount(usual)}</span>
              </>
            )}
          </span>
          <span className={styles.leader} style={{ visibility: "hidden" }} />
          <button className={styles.chip} onClick={() => showMonth(chosen.month)}>
            Buka {monthLabel(chosen.month, false)}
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
      <SlipHead title="Kategori dibanding kebiasaan" meta={partial ? `sampai ${by}` : undefined} />
      {rows.length === 0 && (
        <p className={styles.empty}>Belum ada pengeluaran IDR pada bulan-bulan ini.</p>
      )}
      {rows.map((row) => {
        const peak = Math.max(1, ...row.months);
        return (
          <AgainstRow
            key={row.group ?? "none"}
            row={row}
            top={top}
            usualLabel={partial ? `Biasanya sampai ${by}` : "Kebiasaan"}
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
              {`Tiap bulan: ${trends.months.map(({ month, partial }, index) => `${monthLabel(month)}${partial ? " sejauh ini" : ""} ${netAmount(row.months[index])}`).join("; ")}`}
            </span>
          </AgainstRow>
        );
      })}
    </Slip>
  );
}

export function Trends() {
  const { live, wide } = useNota();
  const { trends } = live;
  if (trends === undefined) {
    return (
      <>
        <h1 className={wide ? styles.screenTitle : styles.srOnly}>Tren</h1>
        <p className={styles.lead} role="status">
          Memuat tren…
        </p>
      </>
    );
  }
  if (trends === null || trends.months.length === 0) {
    return (
      <>
        <h1 className={wide ? styles.screenTitle : styles.srOnly}>Tren</h1>
        <p className={styles.lead}>
          {trends === null
            ? "Catatan belum dapat dimuat. Coba muat ulang."
            : "Belum ada transaksi."}
        </p>
      </>
    );
  }
  const usual = median(
    trends.months.filter(({ partial }) => !partial).map(({ spentMinor }) => spentMinor),
  );
  return (
    <>
      <h1 className={wide ? styles.screenTitle : styles.srOnly}>Tren</h1>
      <Lead trends={trends} />
      <MonthsSlip trends={trends} usual={usual} />
      <AgainstSlip trends={trends} />
    </>
  );
}
