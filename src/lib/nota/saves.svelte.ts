import {
  emptySheet,
  payeeKey,
  sheetReducer,
  type GroupSave,
  type RepeatingPaymentEnd,
} from "../../../app/month";
import type { Live } from "../record-types";
import type { GroupId } from "../../../domain/groups";

type EndSave = RepeatingPaymentEnd & { name: string; request: number };
export const sameEnd = (a: RepeatingPaymentEnd, b: RepeatingPaymentEnd) =>
  payeeKey(a.counterparty) === payeeKey(b.counterparty) &&
  a.currency === b.currency &&
  a.lastPaidAt === b.lastPaidAt;
export function createSaves(live: () => Live) {
  let sheet = $state(emptySheet);
  let pending = $state<EndSave[]>([]);
  let errors = $state<EndSave[]>([]);
  let request = 0;
  let disposed = false;
  const dispatch = (action: Parameters<typeof sheetReducer>[1]) => {
    if (!disposed) sheet = sheetReducer(sheet, action);
  };
  function save(
    payee: { name: string; counterparty: string },
    group: GroupId | null,
    advance: boolean,
  ) {
    if (sheet.pending.some(({ name }) => name === payee.name)) return;
    const attempt: GroupSave = { ...payee, group, request: ++request };
    dispatch({ type: "save", save: attempt, advance });
    void Promise.resolve()
      .then(() => live().setPayeeGroup(payee.counterparty, group))
      .then(
        () => dispatch({ type: "settled", request: attempt.request, failed: false }),
        () => dispatch({ type: "settled", request: attempt.request, failed: true }),
      );
  }
  function end(payment: RepeatingPaymentEnd) {
    if (pending.some((item) => sameEnd(item, payment))) return;
    const attempt = { ...payment, name: payeeKey(payment.counterparty), request: ++request };
    pending = [...pending, attempt];
    errors = errors.filter((error) => !sameEnd(error, payment));
    const settle = () => {
      if (!disposed) pending = pending.filter((item) => item.request !== attempt.request);
    };
    void Promise.resolve()
      .then(() => {
        const { counterparty, currency, lastPaidAt } = payment;
        return live().endRepeatingPayment({ counterparty, currency, lastPaidAt });
      })
      .then(settle, () => {
        settle();
        if (!disposed) errors = [...errors, attempt];
      });
  }
  return {
    get sheet() {
      return sheet;
    },
    get pending() {
      return pending;
    },
    get errors() {
      return errors;
    },
    get pendingGroups() {
      return new Map(
        sheet.pending
          .filter(({ name, request }) => sheet.latest[name] === request)
          .map(({ name, group }) => [name, group]),
      );
    },
    dispatch,
    save,
    end,
    dispose() {
      disposed = true;
    },
  };
}
