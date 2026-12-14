import { merchantAvailable } from "./merchants";
import type { HomeRecord } from "../src/lib/record-types";
import { readHome, readRevision } from "./home";
import type { Env } from "./env";
import { Ledger } from "./ledger";
import { agentConfig } from "./sumopod";
import { readAskMode } from "./ask-access";

export async function homeResponse(
  env: Env,
  userId: string,
  today: string,
  previous: string | null,
): Promise<HomeRecord | { unchanged: true }> {
  const publicKey = env.VAPID_PUBLIC_KEY || null;
  const agentAvailable = !!agentConfig(env, userId);
  const merchants = merchantAvailable(env, userId);
  async function version(revision: string) {
    // Bump when derived Home values or the wire contract change.
    const key = JSON.stringify([
      "home-v3",
      merchants,
      userId,
      today,
      revision,
      publicKey,
      agentAvailable,
    ]);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    return btoa(String.fromCharCode(...new Uint8Array(digest, 0, 16)));
  }
  if (previous && previous === (await version(await readRevision(env.DB, userId))))
    return { unchanged: true };
  const home = await readHome(env.DB, userId, today);
  const transactions = await new Ledger(env.DB, userId).withGrabTrips(home.transactions);
  const { spentMinor, usualSpentMinor, rules, days, transfer, failedToday } = home;
  return {
    today,
    revision: await version(home.revision),
    publicKey,
    agentAvailable,
    askMode: await readAskMode(env.DB, userId),
    merchantAvailable: merchants,
    failedToday,
    preferences: { onboarded: home.onboarded },
    data: {
      spentMinor,
      usualSpentMinor,
      rules,
      days,
      transfer: transfer && {
        counterparty: transfer.counterparty,
        amountMinor: transfer.amountMinor,
      },
      transactions: transactions.map(
        ({
          _id,
          _creationTime,
          occurredAt,
          amountMinor,
          currency,
          direction,
          group,
          counterparty,
          incoming,
          trip,
        }) => ({
          _id,
          _creationTime,
          occurredAt,
          amountMinor,
          currency,
          direction,
          group,
          counterparty,
          incoming,
          trip,
        }),
      ),
    },
  };
}
