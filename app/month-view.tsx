"use client";

import { useEffect, useId, useReducer, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { formatAmount, formatUnsignedAmount, netAmount } from "./money";
import {
  dayLabel,
  daysFor,
  displayName,
  emptySheet,
  jakartaDate,
  monthLabel,
  payeeKey,
  payeeHref,
  payeesFor,
  sheetReducer,
  shiftMonth,
  transactionName,
  type GroupId,
  type GroupSuggestion,
  type GroupSave,
  type MonthData,
  type Payee,
  type RepeatingPaymentEnd,
  type SheetState,
} from "./month";
import { PaceChart } from "./pace-chart";

type Props = {
  data: MonthData | null | undefined;
  month: string;
  today: string;
  groupChoices: readonly { id: GroupId; label: string }[];
  onChangeMonth: (month: string) => void;
  onSetPayeeGroup: (counterparty: string, group: GroupId | null) => Promise<unknown>;
  onEndRepeatingPayment: (payment: RepeatingPaymentEnd) => Promise<unknown>;
};
type EndSave = RepeatingPaymentEnd & { name: string; request: number };

const groupColor = (group: GroupId | null): CSSProperties =>
  ({ "--group-color": `var(--group-${group ?? "ungrouped"})` }) as CSSProperties;

function GroupSheet({
  children,
  onClose,
  titleId,
  descriptionId,
}: {
  children: React.ReactNode;
  onClose: () => void;
  titleId: string;
  descriptionId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = overflow;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="group-sheet"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          onClose();
      }}
    >
      <button
        type="button"
        className="sheet-close"
        aria-label="Close group choices"
        onClick={onClose}
      >
        ×
      </button>
      {children}
    </dialog>
  );
}

export function SaveErrors<T extends { counterparty: string; request: number }>({
  errors,
  onRetry,
  action = "save",
}: {
  errors: T[];
  onRetry: (error: T) => void;
  action?: string;
}) {
  return (
    <div className="save-errors">
      {errors.map((error) => (
        <p className="failure" role="alert" key={error.request}>
          Couldn&apos;t {action} {displayName(error.counterparty) || "No name provided"}.{" "}
          <button type="button" onClick={() => onRetry(error)}>
            Try again
          </button>
        </p>
      ))}
    </div>
  );
}

export function PayeeGroupSheet({
  sheet,
  groupChoices,
  onClose,
  onSave,
  suggestions = [],
  amountPeriod = "this month",
}: {
  sheet: SheetState;
  groupChoices: Props["groupChoices"];
  onClose: () => void;
  onSave: (name: string, group: GroupId | null, advance: boolean) => void;
  suggestions?: readonly GroupSuggestion[];
  amountPeriod?: string;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const currentPayee = sheet.payees[sheet.index];
  const errors = sheet.errors.filter(({ request }) => sheet.requests.includes(request));
  const pending = sheet.pending.filter(({ request }) => sheet.requests.includes(request));
  const payee = currentPayee ?? (sheet.hadFailure ? undefined : sheet.payees.at(-1));
  const saving = pending.length > 0 && (!currentPayee || sheet.remove);
  const suggestedGroup =
    currentPayee?.group === null
      ? suggestions.find(({ name }) => name === currentPayee.name)?.group
      : undefined;
  const suggestion = groupChoices.find(({ id }) => id === suggestedGroup);
  useEffect(() => {
    heading.current?.focus();
  }, [sheet.index, payee?.name]);
  if (!sheet.open) return null;
  return (
    <GroupSheet
      onClose={onClose}
      titleId={`${id}-sheet-title`}
      descriptionId={payee ? `${id}-sheet-description` : undefined}
    >
      {(!payee || sheet.payees.length > 1) && (
        <p className="sheet-step muted">
          {payee
            ? `${Math.min(sheet.index + 1, sheet.payees.length)} of ${sheet.payees.length}`
            : "Done"}
        </p>
      )}
      <h2 ref={heading} tabIndex={-1} id={`${id}-sheet-title`}>
        {payee ? displayName(payee.counterparty) || "No name provided" : "Payees reviewed"}
      </h2>
      {payee && (
        <p id={`${id}-sheet-description`} className="sheet-description">
          The choice applies to every payment to this payee.
        </p>
      )}
      {payee ? (
        <>
          <p className="sheet-amount">
            {netAmount(payee.amountMinor)} <span className="muted">{amountPeriod}</span>
          </p>
          {payee.otherAmounts.map(({ currency, amountMinor }) => (
            <p className="muted" key={currency}>
              {netAmount(amountMinor, currency)} · not counted
            </p>
          ))}
          {currentPayee && (
            <>
              {suggestion && (
                <button
                  type="button"
                  className="suggested-group"
                  disabled={saving}
                  onClick={() => onSave(payee.name, suggestion.id, true)}
                >
                  <span
                    className="group-dot"
                    style={groupColor(suggestion.id)}
                    aria-hidden="true"
                  />
                  {suggestion.label} · Suggested
                </button>
              )}
              <div className="group-choices">
                {groupChoices.map(({ id: group, label }) => (
                  <button
                    type="button"
                    key={group}
                    aria-pressed={payee.group === group}
                    disabled={saving}
                    onClick={() => onSave(payee.name, group, true)}
                  >
                    <span
                      className="group-dot"
                      data-group={group}
                      style={groupColor(group)}
                      aria-hidden="true"
                    />
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
          {sheet.remove && currentPayee && (
            <button
              type="button"
              className="remove-group"
              disabled={saving}
              onClick={() => onSave(payee.name, null, true)}
            >
              Remove group
            </button>
          )}
        </>
      ) : (
        <p className="sheet-result" role="status">
          {saving ? "Saving groups…" : "Some groups could not be saved."}
        </p>
      )}
      {saving && payee && (
        <p className="sheet-result" role="status">
          Saving groups…
        </p>
      )}
      <SaveErrors errors={errors} onRetry={(error) => onSave(error.name, error.group, false)} />
      {!payee && (
        <button type="button" className="sheet-done" onClick={onClose}>
          Done
        </button>
      )}
    </GroupSheet>
  );
}

export function usePayeeGroups(payees: Payee[], onSetPayeeGroup: Props["onSetPayeeGroup"]) {
  const [sheet, dispatch] = useReducer(sheetReducer, emptySheet);
  const request = useRef(0);
  const close = () => dispatch({ type: "close" });
  function start(payees: Payee[], remove: boolean) {
    dispatch({ type: "open", payees, remove });
  }
  function save(name: string, group: GroupId | null, advance: boolean) {
    const counterparty =
      payees.find((payee) => payee.name === name)?.counterparty ??
      sheet.errors.find((error) => error.name === name)?.counterparty ??
      sheet.payees.find((payee) => payee.name === name)?.counterparty ??
      "";
    const attempt: GroupSave = { name, counterparty, group, request: ++request.current };
    dispatch({ type: "save", save: attempt, advance });
    void Promise.resolve()
      .then(() => onSetPayeeGroup(name, group))
      .then(
        () => dispatch({ type: "settled", request: attempt.request, failed: false }),
        () => dispatch({ type: "settled", request: attempt.request, failed: true }),
      );
  }
  return { sheet, close, start, save };
}

export function MonthView({
  data,
  month,
  today,
  groupChoices,
  onChangeMonth,
  onSetPayeeGroup,
  onEndRepeatingPayment,
}: Props) {
  const [filter, setFilter] = useState<GroupId | null | undefined>();
  const [viewMonth, setViewMonth] = useState(month);
  const payees = payeesFor(data?.transactions ?? []);
  const { sheet, close, start, save } = usePayeeGroups(payees, onSetPayeeGroup);
  const [pendingEnds, setPendingEnds] = useState<EndSave[]>([]);
  const [endErrors, setEndErrors] = useState<EndSave[]>([]);
  const request = useRef(0);
  const id = useId();
  if (viewMonth !== month) {
    setViewMonth(month);
    setFilter(undefined);
    close();
  }
  const current = month === today.slice(0, 7);
  const groupLabel = (group: GroupId | null) =>
    groupChoices.find(({ id }) => id === group)?.label ?? "Not grouped";
  function endPayment(payment: RepeatingPaymentEnd) {
    const { counterparty, currency, lastPaidAt } = payment;
    const name = payeeKey(counterparty);
    const matches = (save: EndSave) =>
      save.name === name && save.currency === currency && save.lastPaidAt === lastPaidAt;
    if (pendingEnds.some(matches)) return;
    const attempt: EndSave = {
      name,
      counterparty,
      currency,
      lastPaidAt,
      request: ++request.current,
    };
    setPendingEnds((pending) => [...pending, attempt]);
    setEndErrors((errors) => errors.filter((error) => !matches(error)));
    void Promise.resolve()
      .then(() => onEndRepeatingPayment({ counterparty, currency, lastPaidAt }))
      .then(
        () =>
          setPendingEnds((pending) => pending.filter(({ request }) => request !== attempt.request)),
        () => {
          setPendingEnds((pending) => pending.filter(({ request }) => request !== attempt.request));
          setEndErrors((errors) => [...errors, attempt]);
        },
      );
  }
  const counted = data?.groups.filter(({ group }) => group !== "own") ?? [];
  const own = data?.groups.find(({ group }) => group === "own");
  const barTotal = counted.reduce((sum, { amountMinor }) => sum + Math.max(0, amountMinor), 0);
  const days = daysFor(data?.transactions ?? [], filter);
  const bigPayments = data?.transactions.filter(({ big }) => big) ?? [];

  return (
    <>
      <nav className="month-bar" aria-label="Spending month">
        <button
          type="button"
          aria-label="Previous month"
          disabled={!data?.earliestMonth || month <= data.earliestMonth}
          onClick={() => onChangeMonth(shiftMonth(month, -1))}
        >
          ‹
        </button>
        <h1 aria-live="polite">{monthLabel(month)}</h1>
        <button
          type="button"
          aria-label="Next month"
          disabled={month >= today.slice(0, 7)}
          onClick={() => onChangeMonth(shiftMonth(month, 1))}
        >
          ›
        </button>
      </nav>
      <Link className="text-button trends-link" href={`/trends?month=${month}`}>
        Trends across months <span aria-hidden="true">↗</span>
      </Link>
      {data === undefined ? (
        <p className="empty" role="status">
          Loading this month…
        </p>
      ) : data === null ? (
        <p className="empty">This record is unavailable.</p>
      ) : (
        <div className="month-layout">
          <div className="month-overview">
            <section className="spending-summary" aria-labelledby={`${id}-spent`}>
              <h2 id={`${id}-spent`}>
                {current
                  ? `Spent so far in ${monthLabel(month, false)}`
                  : `Spent in ${monthLabel(month)}`}
              </h2>
              <p className="spent-amount">{formatUnsignedAmount(data.spentMinor)}</p>
              <dl className="spending-split">
                <div>
                  <dt>Everyday</dt>
                  <dd>{netAmount(data.everydayMinor)}</dd>
                </div>
                <div>
                  <dt>Big payments</dt>
                  <dd>{netAmount(data.bigMinor)}</dd>
                </div>
              </dl>
              {data.normalMinor !== null && (
                <p className="normal-amount">
                  {current
                    ? `Normal everyday by ${dayLabel(today, false)}`
                    : "Normal everyday in a month"}
                  : {netAmount(data.normalMinor)}
                </p>
              )}
              <PaceChart key={month} pace={data.pace} month={month} today={today} />
            </section>
            <section className="group-summary" aria-label="Spending by group">
              <div className="spending-bar" aria-hidden="true">
                {counted
                  .filter(({ amountMinor }) => amountMinor > 0)
                  .map(({ group, amountMinor }) => (
                    <span
                      key={group ?? "ungrouped"}
                      data-group={group ?? "ungrouped"}
                      style={{ ...groupColor(group), width: `${(amountMinor / barTotal) * 100}%` }}
                    />
                  ))}
              </div>
              <ul className="group-rows">
                {counted.map(({ group, amountMinor, count }) => (
                  <li key={group ?? "ungrouped"}>
                    <button
                      type="button"
                      className="group-row"
                      aria-pressed={filter === group}
                      onClick={() => setFilter(filter === group ? undefined : group)}
                    >
                      <span
                        className="group-dot"
                        data-group={group ?? "ungrouped"}
                        style={groupColor(group)}
                        aria-hidden="true"
                      />
                      <span className="group-name">
                        {groupLabel(group)}
                        <span className="muted">
                          {count} {count === 1 ? "payment" : "payments"}
                        </span>
                      </span>
                      <span className="group-amount">{netAmount(amountMinor)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {own && (
                <button
                  type="button"
                  className="group-row own-group"
                  aria-pressed={filter === own.group}
                  onClick={() => setFilter(filter === own.group ? undefined : own.group)}
                >
                  <span
                    className="group-dot"
                    data-group={own.group ?? "ungrouped"}
                    style={groupColor(own.group)}
                    aria-hidden="true"
                  />
                  <span className="group-name">
                    Not counted · {groupLabel(own.group)}
                    <span className="muted">
                      {own.count} {own.count === 1 ? "payment" : "payments"}
                    </span>
                  </span>
                  <span className="group-amount">{netAmount(own.amountMinor)}</span>
                </button>
              )}
            </section>
            {bigPayments.length > 0 && (
              <section className="big-payments" aria-labelledby={`${id}-big`}>
                <h2 id={`${id}-big`}>Big payments</h2>
                <ul className="records">
                  {bigPayments.map((transaction) => (
                    <li key={transaction._id}>
                      <Link
                        className="transaction-row"
                        href={payeeHref(payeeKey(transaction.counterparty), month)}
                      >
                        <span className="record-copy">
                          <span className="payee-name">{transactionName(transaction)}</span>
                          <span className="muted">
                            <time dateTime={jakartaDate(transaction.occurredAt)}>
                              {dayLabel(jakartaDate(transaction.occurredAt), false)}
                            </time>{" "}
                            · {groupLabel(transaction.group)}
                          </span>
                        </span>
                        <span className={`amount ${transaction.direction}`}>
                          {formatAmount(transaction)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {data.ungroupedPayees > 0 && (
              <button
                type="button"
                className="group-prompt"
                onClick={() =>
                  start(
                    payees.filter(({ group }) => group === null),
                    false,
                  )
                }
              >
                {data.ungroupedPayees}{" "}
                {data.ungroupedPayees === 1 ? "payee this month has" : "payees this month have"} no
                group<span aria-hidden="true">→</span>
              </button>
            )}
            {current && data.repeating.length > 0 && (
              <section className="repeating-payments" aria-labelledby={`${id}-repeating`}>
                <div className="repeating-heading">
                  <h2 id={`${id}-repeating`}>Repeating payments</h2>
                  <span className="muted">
                    {formatUnsignedAmount(
                      data.repeating.reduce(
                        (sum, payment) =>
                          sum + (payment.currency === "IDR" ? payment.amountMinor : 0),
                        0,
                      ),
                    )}{" "}
                    a month
                  </span>
                </div>
                <ul className="repeating-rows">
                  {data.repeating.map((payment) => (
                    <li className="repeating-row" key={`${payment.name}-${payment.currency}`}>
                      <span
                        className="group-dot"
                        data-group={payment.group ?? "ungrouped"}
                        style={groupColor(payment.group)}
                        aria-hidden="true"
                      />
                      <span className="record-copy">
                        <Link className="payee-name" href={payeeHref(payment.name, month)}>
                          {displayName(payment.counterparty) || "No name provided"}
                        </Link>
                        <span className="muted">
                          {payment.nextDate < today ? "Expected" : "Next"}{" "}
                          <time dateTime={payment.nextDate}>
                            {dayLabel(payment.nextDate, false)}
                          </time>
                        </span>
                      </span>
                      <span className="amount">
                        {formatUnsignedAmount(payment.amountMinor, payment.currency)}
                      </span>
                      <button
                        type="button"
                        className="text-button end-repeating-payment"
                        aria-label={`End repeating payment to ${displayName(payment.counterparty) || "No name provided"} in ${payment.currency}`}
                        disabled={pendingEnds.some(
                          (save) =>
                            save.name === payment.name &&
                            save.currency === payment.currency &&
                            save.lastPaidAt === payment.lastPaidAt,
                        )}
                        onClick={() => endPayment(payment)}
                      >
                        End
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="muted">Same payee and amount about a month apart.</p>
              </section>
            )}
            <SaveErrors errors={endErrors} onRetry={endPayment} action="end repeating payment to" />
            {!sheet.open && (
              <SaveErrors
                errors={sheet.errors}
                onRetry={(error) => save(error.name, error.group, false)}
              />
            )}
          </div>
          <section className="day-list" aria-label="Transactions">
            {filter !== undefined && (
              <div className="list-filter">
                <span>{groupLabel(filter)}</span>
                <button type="button" onClick={() => setFilter(undefined)}>
                  Show all
                </button>
              </div>
            )}
            {days.length === 0 ? (
              <p className="empty">
                {filter === undefined
                  ? "No transactions this month."
                  : "No transactions in this group."}
              </p>
            ) : (
              days.map((day) => (
                <section className="day" key={day.date} aria-labelledby={`${id}-${day.date}`}>
                  <div className="day-heading">
                    <h2 id={`${id}-${day.date}`}>{dayLabel(day.date)}</h2>
                    <span>{netAmount(day.amountMinor)}</span>
                  </div>
                  <ul className="records">
                    {day.transactions.map((transaction) => (
                      <li key={transaction._id}>
                        <Link
                          className="transaction-row"
                          href={payeeHref(payeeKey(transaction.counterparty), month)}
                        >
                          <span className="record-copy">
                            <span className="payee-name">{transactionName(transaction)}</span>
                            <span className="muted">
                              <time dateTime={new Date(transaction.occurredAt).toISOString()}>
                                {new Intl.DateTimeFormat("en-GB", {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                  timeZone: "Asia/Jakarta",
                                }).format(transaction.occurredAt)}
                              </time>{" "}
                              · {groupLabel(transaction.group)}
                            </span>
                          </span>
                          <span className={`amount ${transaction.direction}`}>
                            {formatAmount(transaction)}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              ))
            )}
          </section>
        </div>
      )}
      {sheet.open && (
        <PayeeGroupSheet
          sheet={sheet}
          groupChoices={groupChoices}
          suggestions={data?.suggestions}
          onClose={close}
          onSave={save}
        />
      )}
    </>
  );
}
