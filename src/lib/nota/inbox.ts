import { groups, type GroupId } from "../../../domain/groups";
import type { MonthTransaction } from "../../../app/month";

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
export const inboxPageSize = 20;
export const transactionDateOrder = (a: MonthTransaction, b: MonthTransaction) =>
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
