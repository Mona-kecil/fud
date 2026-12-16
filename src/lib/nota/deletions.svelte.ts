import { summarizePayee } from "../../../domain/spendingRules";
import type { Live, PayeeData } from "../record-types";

type Rows = { transactions: { _id: string }[] };

function without<T extends Rows>(record: T, hidden: ReadonlySet<string>): T {
  if (!record.transactions.some(({ _id }) => hidden.has(_id))) return record;
  return { ...record, transactions: record.transactions.filter(({ _id }) => !hidden.has(_id)) };
}

function withoutFromPayee(payee: PayeeData, hidden: ReadonlySet<string>): PayeeData {
  if (!payee.transactions.some(({ _id }) => hidden.has(_id))) return payee;
  const rest = payee.transactions.filter(({ _id }) => !hidden.has(_id));
  return { ...payee, ...summarizePayee(rest, payee.group, payee.today) };
}

/**
 * The Owner's record with every Transaction whose delete is in flight left out.
 * Screens read lists through this one view, so none of them handles a pending
 * delete itself. Totals from the server catch up when the refresh lands.
 */
export function hideDeleted(live: () => Live, hidden: () => ReadonlySet<string>): Live {
  const data = $derived.by(() => {
    const record = live().data;
    return record ? without(record, hidden()) : record;
  });
  const home = $derived.by(() => {
    const record = live().home;
    return record ? without(record, hidden()) : record;
  });
  const history = $derived.by(() => {
    const rows = live().history;
    return rows ? without({ transactions: rows }, hidden()).transactions : rows;
  });
  const usePayee: Live["usePayee"] = (name, today) => {
    const payee = live().usePayee(name, today);
    return payee ? withoutFromPayee(payee, hidden()) : payee;
  };
  const own: Record<string | symbol, () => unknown> = {
    data: () => data,
    home: () => home,
    history: () => history,
    usePayee: () => usePayee,
  };
  return new Proxy({} as Live, {
    get: (_, key) => (Object.hasOwn(own, key) ? own[key]() : Reflect.get(live(), key)),
  });
}
