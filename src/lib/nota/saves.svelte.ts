import { payeeKey, type GroupSave, type RepeatingPaymentEnd } from "../../../app/month";
import type { Live } from "../record-types";
import type { GroupId } from "../../../domain/groups";

export type TransactionDelete = { id: string; counterparty: string };

export const sameEnd = (a: RepeatingPaymentEnd, b: RepeatingPaymentEnd) =>
  payeeKey(a.counterparty) === payeeKey(b.counterparty) &&
  a.currency === b.currency &&
  a.lastPaidAt === b.lastPaidAt;

function createWrites<T extends { counterparty: string }>(
  same: (a: T, b: T) => boolean,
  write: (input: T) => Promise<unknown>,
) {
  type Attempt = T & { request: number };
  let pending = $state.raw<Attempt[]>([]);
  let errors = $state.raw<Attempt[]>([]);
  let request = 0;
  let disposed = false;

  async function submit(input: T) {
    if (disposed || pending.some((item) => same(item, input))) return;
    const attempt = { ...input, request: ++request };
    pending = [...pending, attempt];
    errors = errors.filter((error) => !same(error, input));
    try {
      await write(input);
    } catch {
      if (!disposed) errors = [...errors, attempt];
    } finally {
      if (!disposed) pending = pending.filter((item) => item !== attempt);
    }
  }

  return {
    get pending() {
      return pending;
    },
    get errors() {
      return errors;
    },
    submit,
    dispose() {
      disposed = true;
    },
  };
}

export function createSaves(live: () => Live) {
  let disposed = false;
  let receipt = $state.raw<(GroupSave & { id: string }) | null>(null);
  let reversing = $state(false);
  let failed = $state(false);
  const corrections = createWrites<GroupSave>(
    (a, b) => a.name === b.name,
    async (input) => {
      const { counterparty, group, transfer } = input;
      const owner = live();
      const id = transfer
        ? await owner.setPayeeGroup(counterparty, group, true)
        : await owner.setPayeeGroup(counterparty, group);
      if (disposed || live() !== owner) return;
      failed = false;
      receipt = typeof id === "string" && owner.undoCorrection ? { ...input, id } : null;
    },
  );
  const endings = createWrites<RepeatingPaymentEnd>(
    sameEnd,
    ({ counterparty, currency, lastPaidAt }) =>
      live().endRepeatingPayment({ counterparty, currency, lastPaidAt }),
  );
  const deletions = createWrites<TransactionDelete>(
    (a, b) => a.id === b.id,
    ({ id }) => live().deleteTransaction(id),
  );
  return {
    corrections,
    endings,
    deletions,
    get pendingGroups() {
      return new Map(corrections.pending.map(({ name, group }) => [name, group]));
    },
    get pendingDeletions(): ReadonlySet<string> {
      return new Set(deletions.pending.map(({ id }) => id));
    },
    undo: {
      get receipt() {
        return receipt;
      },
      get pending() {
        return reversing;
      },
      get failed() {
        return failed;
      },
      dismiss() {
        if (!reversing) receipt = null;
      },
      async submit() {
        const current = receipt;
        const undo = live().undoCorrection;
        if (
          !current ||
          !undo ||
          reversing ||
          disposed ||
          corrections.pending.some((item) => item.name === current.name)
        )
          return;
        reversing = true;
        failed = false;
        try {
          await undo(current.id);
          if (!disposed && current === receipt) receipt = null;
        } catch {
          if (!disposed && current === receipt) failed = true;
        } finally {
          if (!disposed) reversing = false;
        }
      },
    },
    save(
      { name, counterparty }: Pick<GroupSave, "name" | "counterparty">,
      group: GroupId | null,
      transfer?: true,
    ) {
      if (reversing && receipt?.name === name) return;
      void corrections.submit({ name, counterparty, group, ...(transfer ? { transfer } : {}) });
    },
    dispose() {
      disposed = true;
      corrections.dispose();
      endings.dispose();
      deletions.dispose();
    },
  };
}
