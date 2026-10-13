"use client";

import { useEffect, useRef, useState } from "react";
import type { RepeatingPayment } from "../../convex/spendingRules";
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
import { plural, standing } from "../standing";
import { clock, cx, daysUntil, groupLabel, useMonth, useNota } from "./context";
import { ChevronLeft, ChevronRight } from "./icons";
import { Pace } from "./pace";
import { Dot, Rolling, Slip, SlipHead } from "./paper";
import styles from "./nota.module.css";

export function MonthBar() {
  const { live, showMonth } = useNota();
  const { month, currentMonth, data } = live;
  const earliest = data?.earliestMonth ?? null;
  return (
    <nav className={styles.monthBar} aria-label="Spending month">
      <button
        className={styles.iconButton}
        aria-label="Previous month"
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
        aria-label="Next month"
        disabled={month >= currentMonth}
        onClick={() => showMonth(shiftMonth(month, 1))}
      >
        <ChevronRight />
      </button>
    </nav>
  );
}

export function Answer() {
  const { live } = useNota();
  const data = useMonth();
  const current = live.month === live.currentMonth;
  if (data.normalMinor === null) {
    return (
      <p className={styles.answer}>No usual yet. fud needs three earlier months to compare.</p>
    );
  }
  const { text, gap, level } = standing(data.everydayMinor, data.normalMinor);
  const when = current ? `by ${dayLabel(live.today, false)}` : "for the month";
  if (gap === null) return <p className={styles.answer}>Everyday: {text.toLowerCase()}.</p>;
  if (text === "At usual") {
    return (
      <p className={styles.answer}>
        Everyday {current ? "runs" : "ended"} at usual {when}.
      </p>
    );
  }
  return (
    <p className={styles.answer}>
      Everyday {current ? "runs" : "ran"}{" "}
      <span className={styles.level} data-level={level ?? undefined}>
        <Rolling value={Math.abs(gap)} />
      </span>{" "}
      {gap > 0 ? "above" : "under"} usual {when}.
    </p>
  );
}

export function TotalSlip() {
  const { live } = useNota();
  const data = useMonth();
  const [open, setOpen] = useState(false);
  const current = live.month === live.currentMonth;
  return (
    <Slip>
      <div className={styles.line}>
        <span className={styles.name}>Everyday</span>
        <span className={styles.leader} />
        <Rolling value={data.everydayMinor} signed className={styles.amount} />
      </div>
      {data.normalMinor !== null && (
        <div className={cx(styles.line, styles.muted)} style={{ fontSize: 13, marginTop: 2 }}>
          <span>{current ? `Usual by ${dayLabel(live.today, false)}` : "Usual month"}</span>
          <span className={styles.leader} />
          <span className={cx(styles.num, styles.amount)} style={{ fontSize: 12.5 }}>
            {formatUnsignedAmount(data.normalMinor)}
          </span>
        </div>
      )}
      <div className={styles.line} style={{ marginTop: 8 }}>
        <span className={styles.name}>Big Payments</span>
        <span className={styles.leader} />
        <Rolling
          value={data.bigMinor}
          signed
          className={cx(styles.amount, data.bigMinor > 0 && styles.red)}
        />
      </div>
      <hr className={styles.double} />
      <div className={styles.totalLine}>
        <span className={styles.totalLabel}>
          {current ? `Spent so far in ${monthLabel(live.month, false)}` : "Total spent"}
        </span>
        <Rolling value={data.spentMinor} signed className={styles.totalAmount} />
      </div>
      <button
        className={cx(styles.chip, styles.ruleToggle)}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "Hide the rules" : "How fud counts"}
      </button>
      {open && (
        <p className={cx(styles.rule, styles.reveal)}>
          Spent counts every IDR payment minus refunds, except transfers to My accounts. A Big
          Payment is Rent, Education, Travel, or any payment of Rp 800.000 or more. Everyday is the
          rest. Usual is the median Everyday of up to six earlier months at the same day, once there
          are three.
        </p>
      )}
    </Slip>
  );
}

export function PaceSlip() {
  const { live } = useNota();
  const data = useMonth();
  return (
    <Slip>
      <SlipHead title="Pace" meta="Everyday, day by day" />
      <Pace
        key={live.month}
        month={live.month}
        current={live.month === live.currentMonth}
        everyday={data.pace.everydayMinor}
        usual={data.pace.normalMinor}
      />
    </Slip>
  );
}

// A few Payees fit inline; the rest wait behind "Review all".
const inline = 3;

export function DecisionSlip() {
  const { chooseGroups, saveGroup, openPayee } = useNota();
  const data = useMonth();
  const ungrouped = payeesFor(data.transactions).filter(({ group }) => group === null);
  if (ungrouped.length === 0) return null;
  const suggestions = data.suggestions;
  return (
    <Slip>
      <SlipHead title="Needs a Group" meta={ungrouped.length} />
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
                    {displayName(payee.counterparty) || "No name provided"}
                  </span>
                  <span className={styles.leader} />
                  <span className={cx(styles.num, styles.amount)}>
                    {payee.amountMinor === 0 && payee.otherAmounts.length > 0
                      ? netAmount(payee.otherAmounts[0].amountMinor, payee.otherAmounts[0].currency)
                      : netAmount(payee.amountMinor)}
                  </span>
                </span>
                <span className={styles.rowSub}>
                  {plural(count, "payment")}
                  {suggestion ? ` · looks like ${groupLabel(suggestion)}` : ""}
                </span>
              </span>
            </button>
            <div className={styles.decisionActions}>
              {suggestion && (
                <button className={styles.button} onClick={() => saveGroup(payee, suggestion)}>
                  Add to {groupLabel(suggestion)}
                </button>
              )}
              <button
                className={styles.button}
                data-quiet=""
                onClick={() => chooseGroups([payee], { suggestions })}
              >
                {suggestion ? "Other Group" : "Choose a Group"}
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
          Review all {ungrouped.length}
        </button>
      )}
    </Slip>
  );
}

function EndButton({ payment }: { payment: RepeatingPayment }) {
  const { endPayment, ending } = useNota();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  const name = displayName(payment.counterparty) || "No name provided";
  return (
    <button
      className={styles.button}
      data-quiet={armed ? undefined : ""}
      data-danger={armed ? "" : undefined}
      disabled={ending(payment)}
      aria-label={
        armed
          ? `Confirm: end repeating payment to ${name} in ${payment.currency}`
          : `End repeating payment to ${name} in ${payment.currency}`
      }
      onClick={() => {
        // A second tap confirms, so a stray tap on a list row ends nothing.
        if (!armed) return setArmed(true);
        setArmed(false);
        endPayment(payment);
      }}
    >
      {armed ? "Tap to end" : "End"}
    </button>
  );
}

export function RepeatingSlip() {
  const { live, openPayee } = useNota();
  const { repeating } = useMonth();
  if (live.month !== live.currentMonth || repeating.length === 0) return null;
  const monthly = repeating.reduce(
    (sum, { currency, amountMinor }) => sum + (currency === "IDR" ? amountMinor : 0),
    0,
  );
  return (
    <Slip>
      <SlipHead title="Repeating Payments" meta={`${formatUnsignedAmount(monthly)} a month`} />
      {repeating.map((payment) => {
        const days = daysUntil(live.today, payment.nextDate);
        const soon = days >= 0 && days <= 7;
        return (
          <div
            key={`${payment.name}-${payment.currency}`}
            className={styles.line}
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
                    {displayName(payment.counterparty) || "No name provided"}
                  </span>
                  <span className={styles.leader} />
                  <span className={cx(styles.num, styles.amount)}>
                    {formatUnsignedAmount(payment.amountMinor, payment.currency)}
                  </span>
                </span>
                <span className={cx(styles.rowSub, soon && styles.red)}>
                  {payment.nextDate < live.today ? "Expected" : "Next"}{" "}
                  {dayLabel(payment.nextDate, false)}
                  {soon ? ` · in ${plural(days, "day")}` : ""}
                </span>
              </span>
            </button>
            <EndButton payment={payment} />
          </div>
        );
      })}
      <p className={styles.rowSub}>Same Payee and amount about a month apart.</p>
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
        title="Big Payments"
        meta={
          big.length === 0 ? undefined : (
            <Rolling value={data.bigMinor} signed className={cx(data.bigMinor > 0 && styles.red)} />
          )
        }
      />
      {big.length === 0 && <p className={styles.empty}>No Big Payments this month.</p>}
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
                {credit ? " · refund" : ""}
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
    <section id="nota-days" aria-label="Transactions" style={{ scrollMarginTop: 64 }}>
      {filter !== undefined && (
        <div className={styles.filterBar}>
          <span>
            Showing <strong>{groupLabel(filter)}</strong>
          </span>
          <button className={styles.chip} onClick={() => showGroup(undefined)}>
            Show all
          </button>
        </div>
      )}
      {days.length === 0 && (
        <Slip>
          <p className={styles.empty}>
            {filter === undefined
              ? "No Transactions this month."
              : "No Transactions in this Group."}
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

function TransactionRow({ transaction }: { transaction: MonthTransaction }) {
  const { live, openPayee } = useNota();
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
      <time
        className={cx(styles.time, styles.num)}
        dateTime={new Date(transaction.occurredAt).toISOString()}
      >
        {clock(transaction.occurredAt)}
      </time>
      <span className={styles.rowText}>
        <span className={styles.line}>
          <span className={styles.name}>
            {unseen && <span className={styles.mark} role="img" aria-label="New" />}
            {transactionName(transaction)}
          </span>
          <span className={styles.leader} />
          <span className={cx(styles.num, styles.amount, transaction.big && !credit && styles.red)}>
            {credit ? "+" : ""}
            {formatUnsignedAmount(transaction.amountMinor, transaction.currency)}
          </span>
        </span>
        <span className={styles.rowSub}>
          <Dot group={transaction.group} />
          {groupLabel(transaction.group)}
          {credit ? " · refund" : ""}
          {foreign ? ` · ${transaction.currency}, not counted` : ""}
          {transaction.big ? " · Big Payment" : ""}
        </span>
      </span>
    </button>
  );
}
