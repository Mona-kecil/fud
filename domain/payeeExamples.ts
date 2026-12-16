import { groups, type GroupId } from "./groups";

const OWNER_EXAMPLE_LIMIT = 60;

export type SavedPayee = { name: string; group: GroupId; transactions: number };

/**
 * Pick the Owner's saved Payees to show a model as examples. Take one per Group in
 * turn, so a rare convention reaches the prompt before a Group with many Payees fills
 * it. Within a Group the Payee with the most Transactions goes first. My accounts and
 * the names being asked about never appear.
 */
export function pickOwnerExamples(
  saved: readonly SavedPayee[],
  exclude: ReadonlySet<string>,
  limit = OWNER_EXAMPLE_LIMIT,
): SavedPayee[] {
  const queues = groups
    .filter(({ id }) => id !== "own")
    .map(({ id }) =>
      saved
        .filter(({ group, name }) => group === id && !exclude.has(name))
        .sort((a, b) => b.transactions - a.transactions || a.name.localeCompare(b.name)),
    );
  const picked: SavedPayee[] = [];
  for (
    let round = 0;
    picked.length < limit && queues.some((queue) => queue.length > round);
    round++
  )
    for (const queue of queues)
      if (queue[round] && picked.length < limit) picked.push(queue[round]);
  return picked;
}
