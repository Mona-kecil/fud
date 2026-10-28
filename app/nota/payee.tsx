"use client";

import { useEffect, useRef, useState } from "react";
import { defaultPreferences } from "../../domain/preferences";
import { summarizePayee } from "../../domain/spendingRules";
import { netAmount, formatUnsignedAmount } from "../money";
import {
  dayLabel,
  displayName,
  jakartaDate,
  monthLabel,
  payeesFor,
  transactionName,
} from "../month";
import { clock, cx, groupLabel, ink, useNota, type PayeeData } from "./context";
import { Dot, Slip, SlipHead } from "./paper";
import styles from "./nota.module.css";

export function PayeeView({ name }: { name: string }) {
  const { live, pendingGroups } = useNota();
  const valid = name.trim().length > 0 && name.length <= 200;
  const payee = live.usePayee(valid ? name : "", live.today);
  if (!valid || payee === null)
    return <p className={styles.lead}>Catatan belum dapat dimuat. Coba muat ulang.</p>;
  if (payee === undefined) {
    return (
      <p className={styles.lead} role="status">
        Memuat penerima…
      </p>
    );
  }
  const group = pendingGroups.get(payee.name);
  const projected =
    group === undefined
      ? payee
      : {
          ...payee,
          ...summarizePayee(
            payee.transactions,
            group,
            payee.today,
            live.preferences?.bigThresholdMinor ?? defaultPreferences.bigThresholdMinor,
          ),
          suggestedGroup: null,
        };
  return <Payee key={name} payee={projected} />;
}

function Payee({ payee }: { payee: PayeeData }) {
  const { live, chooseGroups, saveGroup, showMonth, monthHref, pendingGroups } = useNota();
  const saving = pendingGroups.has(payee.name);
  const [visible, setVisible] = useState(3);
  const [revealed, setRevealed] = useState<string | null>(null);
  const revealedHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    revealedHeading.current?.focus();
  }, [revealed]);

  const own = payee.group === "own";
  const chartLabel = own ? "Perpindahan tiap bulan" : "Pengeluaran tiap bulan";
  const foreign = payee.transactions.some(({ currency }) => currency !== "IDR");
  const peak = Math.max(1, ...payee.months.map(({ amountMinor }) => Math.abs(amountMinor)));
  const suggestion =
    payee.group === null &&
    payee.suggestedGroup &&
    (!live.preferences || live.preferences.groups.includes(payee.suggestedGroup))
      ? payee.suggestedGroup
      : null;
  const sheetPayee = payeesFor(payee.transactions)[0] ?? {
    name: payee.name,
    counterparty: payee.counterparty,
    amountMinor: payee.spentMinor,
    otherAmounts: [],
    group: payee.group,
  };
  const months = new Map<string, PayeeData["transactions"]>();
  for (const transaction of payee.transactions) {
    const month = jakartaDate(transaction.occurredAt).slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), transaction]);
  }
  const monthRows = [...months];
  const monthLink = (month: string) => ({
    href: monthHref(month),
    onClick: (event: React.MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
        return;
      event.preventDefault();
      showMonth(month);
    },
  });

  return (
    <>
      <h1 className={styles.screenTitle}>{displayName(payee.counterparty) || "Tanpa nama"}</h1>
      <p className={styles.lead}>
        <span className={styles.rowSub}>
          {own ? "Dipindahkan · tidak dihitung" : "Pengeluaran"}
        </span>
        <br />
        <strong className={cx(styles.num, styles.payeeTotal)}>{netAmount(payee.spentMinor)}</strong>
        {foreign && <span className={styles.rowSub}> Hanya IDR</span>}
      </p>

      <Slip>
        <div className={styles.line} style={{ alignItems: "center" }}>
          <span className={styles.rowText}>
            <span className={styles.rowSub}>Kategori</span>
            <span className={styles.name} style={{ fontWeight: 650 }}>
              <Dot group={payee.group} />
              {groupLabel(payee.group)}
            </span>
          </span>
        </div>
        <div className={styles.decisionActions}>
          {suggestion !== null && (
            <button className={styles.button} onClick={() => saveGroup(payee, suggestion)}>
              Pilih {groupLabel(suggestion)}
            </button>
          )}
          <button
            className={styles.button}
            data-quiet=""
            disabled={saving}
            onClick={() =>
              chooseGroups([sheetPayee], {
                remove: true,
                period: "sepanjang waktu",
                suggestions: suggestion ? [{ name: payee.name, group: suggestion }] : [],
              })
            }
          >
            {saving ? "Menyimpan…" : "Ubah"}
          </button>
        </div>
      </Slip>

      {payee.months.length > 0 && (
        <Slip>
          <SlipHead title={chartLabel} meta={`sampai ${dayLabel(payee.today, false)}`} />
          <ul className={styles.bars} style={ink(payee.group)} aria-label={chartLabel}>
            {payee.months.map(({ month, amountMinor }) => (
              <li key={month} className={styles.bar}>
                <a
                  className={styles.barLink}
                  aria-label={`${monthLabel(month)}: ${netAmount(amountMinor)}`}
                  {...monthLink(month)}
                >
                  <span
                    className={styles.barFill}
                    data-partial={month === live.currentMonth ? "" : undefined}
                    data-negative={amountMinor < 0 ? "" : undefined}
                    style={{ height: `${(Math.abs(amountMinor) / peak) * 100}%` }}
                  />
                  <span className={cx(styles.barLabel, styles.num)}>
                    {monthLabel(month, false).slice(0, 1)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </Slip>
      )}

      <Slip>
        <dl className={styles.facts}>
          <div>
            <dt>Pembayaran</dt>
            <dd className={styles.num}>{payee.count}</dd>
          </div>
          <div>
            <dt>Rata-rata pembayaran</dt>
            <dd className={styles.num}>
              {payee.averageDebitMinor === null
                ? "—"
                : formatUnsignedAmount(payee.averageDebitMinor)}
            </dd>
          </div>
          <div>
            <dt>Pembayaran pertama</dt>
            <dd className={styles.num}>
              {payee.firstDate ? (
                <time dateTime={payee.firstDate}>{fullDate(payee.firstDate)}</time>
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div>
            <dt>Pembayaran terakhir</dt>
            <dd className={styles.num}>
              {payee.latestDate ? (
                <time dateTime={payee.latestDate}>{fullDate(payee.latestDate)}</time>
              ) : (
                "—"
              )}
            </dd>
          </div>
        </dl>
      </Slip>

      <section aria-label="Transaksi penerima">
        {monthRows.length === 0 && (
          <Slip>
            <p className={styles.empty}>Belum ada transaksi untuk penerima ini.</p>
          </Slip>
        )}
        {monthRows.slice(0, visible).map(([month, transactions]) => (
          <Slip key={month}>
            <h2
              className={styles.dayHead}
              tabIndex={-1}
              ref={month === revealed ? revealedHeading : undefined}
            >
              <a className={styles.headLink} {...monthLink(month)}>
                {monthLabel(month)}
              </a>
              <span className={styles.num}>{transactions.length} pembayaran</span>
            </h2>
            {transactions.map((transaction) => (
              <div key={transaction._id} className={cx(styles.line, styles.payment)}>
                <span className={styles.rowText}>
                  <span className={styles.line}>
                    <span className={styles.name}>{transactionName(transaction)}</span>
                    <span className={styles.leader} />
                    <span className={cx(styles.num, styles.amount, transaction.big && styles.red)}>
                      {transaction.direction === "credit" ? "+" : ""}
                      {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
                    </span>
                  </span>
                  <time
                    className={cx(styles.rowSub, styles.num)}
                    dateTime={new Date(transaction.occurredAt).toISOString()}
                  >
                    {dayLabel(jakartaDate(transaction.occurredAt), false)} ·{" "}
                    {clock(transaction.occurredAt)}
                    {transaction.big ? " · Pembayaran besar" : ""}
                  </time>
                </span>
              </div>
            ))}
          </Slip>
        ))}
        {visible < monthRows.length && (
          <button
            className={cx(styles.chip, styles.reviewAll)}
            onClick={() => {
              setRevealed(monthRows[visible][0]);
              setVisible((count) => count + 6);
            }}
          >
            Tampilkan pembayaran sebelumnya
          </button>
        )}
      </section>
    </>
  );
}

function fullDate(date: string) {
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  }).format(new Date(`${date}T00:00:00+07:00`));
}
