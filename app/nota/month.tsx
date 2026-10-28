"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { defaultPreferences } from "../../domain/preferences";
import type { RepeatingPayment } from "../../domain/spendingRules";
import { formatUnsignedAmount, netAmount } from "../money";
import {
  dayLabel,
  daysFor,
  displayName,
  jakartaDate,
  monthLabel,
  payeeKey,
  payeesFor,
  shiftMonth,
  transactionName,
  type MonthTransaction,
} from "../month";
import { standing, clock, cx, daysUntil, groupLabel, useMonth, useNota } from "./context";
import { ChevronLeft, ChevronRight } from "./icons";
import { Pace } from "./pace";
import { BigPaymentHelp, Dot, Rolling, Slip, SlipHead } from "./paper";
import styles from "./nota.module.css";

export function MonthBar() {
  const { live, showMonth } = useNota();
  const { month, currentMonth, data } = live;
  const earliest = data?.earliestMonth ?? null;
  return (
    <nav className={styles.monthBar} aria-label="Bulan pengeluaran">
      <button
        className={styles.iconButton}
        aria-label="Bulan sebelumnya"
        disabled={earliest === null || month <= earliest}
        onClick={() => showMonth(shiftMonth(month, -1))}
      >
        <ChevronLeft />
      </button>
      <h1 className={styles.monthTitle} aria-live="polite">
        {monthLabel(month)}
      </h1>
      <button
        className={styles.iconButton}
        aria-label="Bulan berikutnya"
        disabled={month >= currentMonth}
        onClick={() => showMonth(shiftMonth(month, 1))}
      >
        <ChevronRight />
      </button>
    </nav>
  );
}

export function Answer() {
  const { live, historyPending } = useNota();
  const data = useMonth();
  const current = live.month === live.currentMonth;
  if (historyPending)
    return (
      <p className={styles.answer} role="status">
        Memperbarui pembanding…
      </p>
    );
  if (data.normalMinor === null) {
    return <p className={styles.answer}>Pembanding tersedia setelah ada tiga bulan sebelumnya.</p>;
  }
  const { text, gap, level } = standing(data.everydayMinor, data.normalMinor);
  const when = current ? `sampai ${dayLabel(live.today, false)}` : "sebulan";
  if (gap === null) return <p className={styles.answer}>Harian: {text.toLowerCase()}.</p>;
  if (text === "Sesuai kebiasaan") {
    return <p className={styles.answer}>Pengeluaran harian sesuai kebiasaan {when}.</p>;
  }
  return (
    <p className={styles.answer}>
      Pengeluaran harian{" "}
      <span className={styles.level} data-level={level ?? undefined}>
        <Rolling value={Math.abs(gap)} />
      </span>{" "}
      {gap > 0 ? "di atas" : "di bawah"} kebiasaan {when}.
    </p>
  );
}

export function TotalSlip() {
  const { live, historyPending } = useNota();
  const data = useMonth();
  const [open, setOpen] = useState(false);
  const current = live.month === live.currentMonth;
  return (
    <section className={styles.totalSummary} aria-label="Ringkasan pengeluaran">
      <p className={styles.totalLabel}>{current ? "Pengeluaran bulan ini" : "Total pengeluaran"}</p>
      <Rolling value={data.spentMinor} signed className={styles.totalAmount} />
      {data.spentMinor > 0 && data.everydayMinor >= 0 && data.bigMinor >= 0 && (
        <div className={styles.splitBar} aria-hidden="true">
          <span style={{ flexGrow: data.everydayMinor }} />
          <span style={{ flexGrow: data.bigMinor }} />
        </div>
      )}
      <div className={styles.totalBreakdown}>
        <div>
          <span className={styles.breakdownLabel}>Harian</span>
          <Rolling value={data.everydayMinor} signed className={styles.amount} />
        </div>
        <div>
          <div className={styles.breakdownHeading}>
            <span className={styles.breakdownLabel}>Pembayaran besar</span>
            <BigPaymentHelp
              threshold={
                live.preferences?.bigThresholdMinor ?? defaultPreferences.bigThresholdMinor
              }
            />
          </div>
          <Rolling value={data.bigMinor} signed className={styles.amount} />
        </div>
      </div>
      {historyPending ? (
        <p className={styles.rule} aria-hidden="true">
          {"\u00a0"}
        </p>
      ) : (
        data.normalMinor !== null && (
          <p className={styles.rule}>
            {current
              ? `Harian biasanya sampai ${dayLabel(live.today, false)}`
              : "Harian biasanya sebulan"}
            : <span className={styles.num}>{formatUnsignedAmount(data.normalMinor)}</span>
          </p>
        )
      )}
      <button
        className={cx(styles.chip, styles.ruleToggle)}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "Tutup perhitungan" : "Cara Fud menghitung"}
      </button>
      {open && (
        <p className={styles.rule}>
          Pengeluaran menghitung pembayaran IDR dikurangi pengembalian dana, di luar transfer ke
          rekening sendiri. Pembayaran mulai{" "}
          {formatUnsignedAmount(
            live.preferences?.bigThresholdMinor ?? defaultPreferences.bigThresholdMinor,
          )}{" "}
          masuk pembayaran besar. Sisanya masuk harian. Kebiasaan memakai median harian dari hingga
          enam bulan sebelumnya pada tanggal yang sama, setelah tersedia tiga bulan.
        </p>
      )}
    </section>
  );
}

export function PaceSlip() {
  const { live, historyPending } = useNota();
  const data = useMonth();
  return (
    <Slip>
      <SlipHead title="Pengeluaran harian" />
      <Pace
        key={live.month}
        month={live.month}
        current={live.month === live.currentMonth}
        everyday={data.pace.everydayMinor}
        usual={data.pace.normalMinor}
        pending={historyPending}
      />
    </Slip>
  );
}

// A few Payees fit inline; the rest wait behind "Review all".
const inline = 3;

export function DecisionSlip() {
  const { live, chooseGroups, saveGroup, openPayee } = useNota();
  const data = useMonth();
  const ungrouped = payeesFor(data.transactions).filter(({ group }) => group === null);
  if (ungrouped.length === 0) return null;
  const suggestions = data.suggestions.filter(
    ({ group }) => !live.preferences || live.preferences.groups.includes(group),
  );
  return (
    <Slip>
      <div className={styles.groupIntro}>
        <SlipHead title="Perlu kategori" meta={ungrouped.length} />
        <Image
          src="/mascot-sorting-v1.png"
          alt=""
          width={96}
          height={104}
          sizes="96px"
          className={styles.groupMascot}
        />
      </div>
      {ungrouped.slice(0, inline).map((payee) => {
        const suggestion = suggestions.find(({ name }) => name === payee.name)?.group;
        const count = data.transactions.filter(
          ({ counterparty }) => payeeKey(counterparty) === payee.name,
        ).length;
        return (
          <div key={payee.name} className={styles.decision}>
            <button className={styles.row} onClick={() => openPayee(payee.name)}>
              <span className={styles.rowText}>
                <span className={styles.line}>
                  <span className={styles.name}>
                    {displayName(payee.counterparty) || "Tanpa nama"}
                  </span>
                  <span className={styles.leader} />
                  <span className={cx(styles.num, styles.amount)}>
                    {payee.amountMinor === 0 && payee.otherAmounts.length > 0
                      ? netAmount(payee.otherAmounts[0].amountMinor, payee.otherAmounts[0].currency)
                      : netAmount(payee.amountMinor)}
                  </span>
                </span>
                <span className={styles.rowSub}>
                  {count} pembayaran
                  {suggestion ? ` · saran: ${groupLabel(suggestion)}` : ""}
                </span>
              </span>
            </button>
            <div className={styles.decisionActions}>
              {suggestion && (
                <button className={styles.button} onClick={() => saveGroup(payee, suggestion)}>
                  Pilih {groupLabel(suggestion)}
                </button>
              )}
              <button
                className={styles.button}
                data-quiet=""
                onClick={() => chooseGroups([payee], { suggestions })}
              >
                {suggestion ? "Kategori lain" : "Pilih kategori"}
              </button>
            </div>
          </div>
        );
      })}
      {ungrouped.length > 1 && (
        <button
          className={cx(styles.chip, styles.reviewAll)}
          onClick={() => chooseGroups(ungrouped, { suggestions })}
        >
          Periksa semua ({ungrouped.length})
        </button>
      )}
    </Slip>
  );
}

function EndButton({ payment }: { payment: RepeatingPayment }) {
  const { endPayment } = useNota();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  const name = displayName(payment.counterparty) || "Tanpa nama";
  return (
    <button
      className={styles.button}
      data-quiet={armed ? undefined : ""}
      data-danger={armed ? "" : undefined}
      aria-label={
        armed
          ? `Konfirmasi: akhiri pembayaran rutin ke ${name} dalam ${payment.currency}`
          : `Akhiri pembayaran rutin ke ${name} dalam ${payment.currency}`
      }
      onClick={() => {
        // A second tap confirms, so a stray tap on a list row ends nothing.
        if (!armed) return setArmed(true);
        setArmed(false);
        endPayment(payment);
      }}
    >
      {armed ? "Ketuk untuk akhiri" : "Akhiri"}
    </button>
  );
}

export function RepeatingSlip() {
  const { live, wide, openPayee, ending, historyPending } = useNota();
  const repeating = useMonth().repeating.filter((payment) => !ending(payment));
  if (wide && (live.month !== live.currentMonth || (!historyPending && repeating.length === 0)))
    return null;
  const monthly = repeating.reduce(
    (sum, { currency, amountMinor }) => sum + (currency === "IDR" ? amountMinor : 0),
    0,
  );
  return (
    <Slip>
      <SlipHead
        title="Pembayaran rutin"
        meta={
          <span
            aria-hidden={historyPending}
            style={{ visibility: historyPending ? "hidden" : undefined }}
          >
            {formatUnsignedAmount(monthly)}/bulan
          </span>
        }
      />
      <div style={{ position: "relative" }} aria-busy={historyPending}>
        {historyPending && (
          <p className={styles.empty} role="status" style={{ position: "absolute", inset: 0 }}>
            Memperbarui pembayaran rutin…
          </p>
        )}
        <div inert={historyPending} style={{ visibility: historyPending ? "hidden" : undefined }}>
          {repeating.length === 0 && (
            <p className={styles.empty}>Belum ada pembayaran rutin bulan ini.</p>
          )}
          {repeating.map((payment) => {
            const days = daysUntil(live.today, payment.nextDate);
            const soon = days >= 0 && days <= 7;
            return (
              <div
                key={`${payment.name}-${payment.currency}`}
                className={cx(styles.line, styles.repeatingRow)}
                style={{ alignItems: "center" }}
              >
                <button
                  className={styles.row}
                  style={{ flex: 1, width: "auto" }}
                  onClick={() => openPayee(payment.name)}
                >
                  <span className={styles.rowText}>
                    <span className={styles.line}>
                      <span className={styles.name}>
                        <Dot group={payment.group} />
                        {displayName(payment.counterparty) || "Tanpa nama"}
                      </span>
                      <span className={styles.leader} />
                      <span className={cx(styles.num, styles.amount)}>
                        {formatUnsignedAmount(payment.amountMinor, payment.currency)}
                      </span>
                    </span>
                    <span className={cx(styles.rowSub, soon && styles.red)}>
                      {payment.nextDate < live.today ? "Perkiraan" : "Berikutnya"}{" "}
                      {dayLabel(payment.nextDate, false)}
                      {soon ? ` · ${days} hari lagi` : ""}
                    </span>
                  </span>
                </button>
                <EndButton payment={payment} />
              </div>
            );
          })}
        </div>
      </div>
      <p className={styles.rowSub}>Penerima dan jumlah sama, berselang sekitar sebulan.</p>
    </Slip>
  );
}

export function BigSlip() {
  const { openPayee } = useNota();
  const data = useMonth();
  const big = data.transactions.filter(({ big }) => big);
  return (
    <Slip>
      <SlipHead
        title="Pembayaran besar"
        meta={
          big.length === 0 ? undefined : (
            <Rolling value={data.bigMinor} signed className={cx(data.bigMinor > 0 && styles.red)} />
          )
        }
      />
      {big.length === 0 && <p className={styles.empty}>Tidak ada pembayaran besar bulan ini.</p>}
      {big.map((transaction) => {
        const credit = transaction.direction === "credit";
        return (
          <button
            key={transaction._id}
            className={styles.row}
            onClick={() => openPayee(payeeKey(transaction.counterparty))}
          >
            <span className={styles.rowText}>
              <span className={styles.line}>
                <span className={styles.name}>{transactionName(transaction)}</span>
                <span className={styles.leader} />
                <span className={cx(styles.num, styles.amount, !credit && styles.red)}>
                  {credit ? "+" : ""}
                  {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
                </span>
              </span>
              <span className={styles.rowSub}>
                {dayLabel(jakartaDate(transaction.occurredAt))} · {groupLabel(transaction.group)}
                {credit ? " · pengembalian dana" : ""}
              </span>
            </span>
          </button>
        );
      })}
    </Slip>
  );
}

export function Days() {
  const { filter, showGroup } = useNota();
  const data = useMonth();
  const days = daysFor(data.transactions, filter);
  return (
    <section id="nota-days" aria-label="Transaksi" style={{ scrollMarginTop: 64 }}>
      {filter !== undefined && (
        <div className={styles.filterBar}>
          <span>
            Kategori <strong>{groupLabel(filter)}</strong>
          </span>
          <button className={styles.chip} onClick={() => showGroup(undefined)}>
            Tampilkan semua
          </button>
        </div>
      )}
      {days.length === 0 && (
        <Slip>
          {filter === undefined && (
            <Image
              className={styles.emptyMascot}
              src="/mascot.png"
              alt=""
              width={110}
              height={110}
            />
          )}
          <p className={styles.empty}>
            {filter === undefined
              ? "Belum ada transaksi bulan ini."
              : "Belum ada transaksi di kategori ini."}
          </p>
        </Slip>
      )}
      {days.map((day) => (
        <Slip key={day.date}>
          <h2 className={styles.dayHead}>
            <span>{dayLabel(day.date)}</span>
            <span className={styles.num}>{day.transactions.length}×</span>
          </h2>
          {day.transactions.map((transaction) => (
            <TransactionRow key={transaction._id} transaction={transaction} />
          ))}
          <div className={styles.subtotal}>
            <span>Subtotal</span>
            <span className={styles.leader} />
            <span className={cx(styles.num, styles.amount)}>{netAmount(day.amountMinor)}</span>
          </div>
        </Slip>
      ))}
    </section>
  );
}

export function TransactionRow({ transaction }: { transaction: MonthTransaction }) {
  const { live, wide, openPayee } = useNota();
  const unseen = live.unseen.has(transaction._id);
  const ref = useRef<HTMLButtonElement>(null);
  const { markSeen } = live;

  useEffect(() => {
    const element = ref.current;
    if (!unseen || !element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A mark clears after the row has sat in view long enough to be read.
    const observer = new IntersectionObserver(
      ([entry]) => {
        clearTimeout(timer);
        if (entry.isIntersecting) timer = setTimeout(() => markSeen(transaction._id), 2400);
      },
      { threshold: 0.9 },
    );
    observer.observe(element);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [unseen, markSeen, transaction._id]);

  const foreign = transaction.currency !== "IDR";
  const credit = transaction.direction === "credit";
  return (
    <button
      ref={ref}
      id={`nota-${transaction._id}`}
      className={cx(styles.row, unseen && styles.printed)}
      onClick={() => {
        markSeen(transaction._id);
        openPayee(payeeKey(transaction.counterparty));
      }}
    >
      {wide && (
        <time
          className={cx(styles.time, styles.num)}
          dateTime={new Date(transaction.occurredAt).toISOString()}
        >
          {clock(transaction.occurredAt)}
        </time>
      )}
      <span className={styles.rowText}>
        <span className={styles.line}>
          <span className={styles.name}>
            {unseen && <span className={styles.mark} role="img" aria-label="Baru" />}
            {transactionName(transaction)}
          </span>
          <span className={styles.leader} />
          <span className={cx(styles.num, styles.amount, transaction.big && !credit && styles.red)}>
            {credit ? "+" : ""}
            {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
          </span>
        </span>
        <span className={styles.rowSub}>
          {!wide && (
            <>
              <time dateTime={new Date(transaction.occurredAt).toISOString()}>
                {new Intl.DateTimeFormat("id-ID", {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                  timeZone: "Asia/Jakarta",
                }).format(transaction.occurredAt)}{" "}
                · {clock(transaction.occurredAt)}
              </time>{" "}
              ·{" "}
            </>
          )}
          <Dot group={transaction.group} />
          {groupLabel(transaction.group)}
          {credit ? " · pengembalian dana" : ""}
          {foreign ? ` · ${transaction.currency}, tidak dihitung` : ""}
          {transaction.big ? " · Pembayaran besar" : ""}
        </span>
      </span>
    </button>
  );
}
