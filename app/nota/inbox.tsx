"use client";

import { useEffect, useLayoutEffect, type RefObject } from "react";
import { groups, type GroupId } from "../../domain/groups";
import { daysFor, monthLabel, shiftMonth, transactionName, type MonthTransaction } from "../month";
import { netAmount } from "../money";
import { groupLabel, useNota } from "./context";
import { TransactionRow } from "./month";
import styles from "./nota.module.css";

export type InboxSelection = {
  page: number;
  group: GroupId | null | undefined;
  query: string;
};
export type InboxChange =
  | { kind: "page"; page: number }
  | { kind: "clamp-page"; page: number }
  | { kind: "group"; group: GroupId | null | undefined }
  | { kind: "query"; query: string };

export function readInboxSelection(params: Pick<URLSearchParams, "get">): InboxSelection {
  const rawPage = params.get("page") ?? "1";
  const page = /^\d+$/.test(rawPage) ? Number(rawPage) : NaN;
  const group = params.get("group");
  return {
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    group: group === "ungrouped" ? null : groups.find(({ id }) => id === group)?.id,
    query: params.get("q") ?? "",
  };
}

export function inboxParams(month: string, selection: InboxSelection) {
  const params = new URLSearchParams({ month });
  if (selection.page > 1) params.set("page", String(selection.page));
  if (selection.group !== undefined) params.set("group", selection.group ?? "ungrouped");
  if (selection.query) params.set("q", selection.query);
  return params;
}

const inboxPageSize = 20;
const transactionDateOrder = (a: MonthTransaction, b: MonthTransaction) =>
  b.occurredAt - a.occurredAt || (a._id < b._id ? -1 : a._id > b._id ? 1 : 0);

export function inboxPageForTransaction({
  transactions,
  id,
}: {
  transactions: readonly MonthTransaction[];
  id: string;
}) {
  const index = transactions.toSorted(transactionDateOrder).findIndex((row) => row._id === id);
  return index < 0 ? null : Math.floor(index / inboxPageSize) + 1;
}

export function MonthSelect() {
  const { live, selectMonth } = useNota();
  const earliest = live.data?.earliestMonth ?? live.month;
  const months: string[] = [];
  for (let month = live.currentMonth; month >= earliest; month = shiftMonth(month, -1))
    months.push(month);
  if (!months.includes(live.month)) months.push(live.month);
  return (
    <select
      className={styles.monthSelect}
      aria-label="Bulan transaksi"
      value={live.month}
      onChange={(event) => selectMonth(event.target.value)}
    >
      {months.map((month) => (
        <option key={month} value={month}>
          {monthLabel(month)}
        </option>
      ))}
    </select>
  );
}

const transactionDate = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Asia/Jakarta",
});

export function Inbox({
  selection,
  onChange,
  listRef,
  positions,
}: {
  selection: InboxSelection;
  onChange: (change: InboxChange) => void;
  listRef: RefObject<HTMLDivElement | null>;
  positions: RefObject<Map<string, number>>;
}) {
  const { live } = useNota();
  const { data } = live;
  const query = selection.query.trim().toLocaleLowerCase("id-ID");
  const matches = [...(data?.transactions ?? [])]
    .sort(transactionDateOrder)
    .filter(
      (transaction) =>
        (selection.group === undefined || transaction.group === selection.group) &&
        `${transactionName(transaction)} ${transaction.counterparty} ${groupLabel(transaction.group)}`
          .toLocaleLowerCase("id-ID")
          .includes(query),
    );
  const pages = Math.max(1, Math.ceil(matches.length / inboxPageSize));
  const page = Math.min(selection.page, pages);
  const rows = matches.slice((page - 1) * inboxPageSize, page * inboxPageSize);
  const days = daysFor(rows);
  useEffect(() => {
    if (data && page !== selection.page) onChange({ kind: "clamp-page", page });
  }, [data, page, selection.page, onChange]);
  const positionKey = inboxParams(live.month, selection).toString();
  useLayoutEffect(() => {
    if (data && page === selection.page && listRef.current)
      listRef.current.scrollTop = positions.current.get(positionKey) ?? 0;
  }, [data, page, selection.page, positionKey, listRef, positions]);
  return (
    <>
      <div className={styles.inboxMonth}>
        <MonthSelect />
        <strong className={styles.num} aria-label="Pengeluaran sebulan">
          {data ? netAmount(data.spentMinor) : "…"}
        </strong>
      </div>
      <div className={styles.inboxControls}>
        <input
          type="search"
          aria-label="Cari transaksi"
          placeholder="Cari transaksi"
          value={selection.query}
          onChange={(event) => onChange({ kind: "query", query: event.target.value })}
        />
        <select
          aria-label="Kategori transaksi"
          value={selection.group === undefined ? "all" : (selection.group ?? "ungrouped")}
          onChange={(event) => {
            const value = event.target.value;
            onChange({
              kind: "group",
              group: value === "ungrouped" ? null : groups.find(({ id }) => id === value)?.id,
            });
          }}
        >
          <option value="all">Semua kategori</option>
          <option value="ungrouped">Belum dikelompokkan</option>
          {groups.map(({ id }) => (
            <option key={id} value={id}>
              {groupLabel(id)}
            </option>
          ))}
        </select>
      </div>
      <div
        className={styles.inboxList}
        ref={listRef}
        onScroll={(event) => {
          if (data && page === selection.page)
            positions.current.set(positionKey, event.currentTarget.scrollTop);
        }}
      >
        <section id="nota-days" aria-label="Transaksi">
          {!data ? (
            <p className={styles.empty} role="status">
              {data === null ? "Catatan belum dapat dimuat. Coba muat ulang." : "Memuat bulan ini…"}
            </p>
          ) : (
            <>
              {rows.length === 0 && (
                <p className={styles.empty}>
                  {data.transactions.length === 0
                    ? "Belum ada transaksi bulan ini."
                    : "Tidak ada transaksi yang cocok."}
                </p>
              )}
              {days.map((day) => (
                <section key={day.date} className={styles.trackingDay}>
                  <h2 className={styles.dayHead}>
                    <span>{transactionDate.format(day.transactions[0].occurredAt)}</span>
                    <span className={styles.num}>{day.transactions.length}×</span>
                  </h2>
                  {day.transactions.map((transaction) => (
                    <TransactionRow key={transaction._id} transaction={transaction} />
                  ))}
                  <div className={styles.subtotal}>
                    <span>Subtotal</span>
                    <span className={styles.leader} />
                    <span className={`${styles.num} ${styles.amount}`}>
                      {netAmount(day.amountMinor)}
                    </span>
                  </div>
                </section>
              ))}
            </>
          )}
        </section>
      </div>
      <nav className={styles.inboxPager} aria-label="Halaman transaksi">
        <button
          className={styles.chip}
          disabled={!data || page === 1}
          onClick={() => onChange({ kind: "page", page: page - 1 })}
        >
          Previous
        </button>
        <span className={styles.num} role="status" aria-label={`Halaman ${page} dari ${pages}`}>
          {page} / {pages}
        </span>
        <button
          className={styles.chip}
          disabled={!data || page === pages}
          onClick={() => onChange({ kind: "page", page: page + 1 })}
        >
          Next
        </button>
      </nav>
    </>
  );
}
