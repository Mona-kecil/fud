import { jakartaDate } from "../domain/spendingRules";
import type { D1Database } from "@cloudflare/workers-types";
import { reconcileHome } from "./home";

// Visit one Owner per hour, walking backward across active days. Check both indexes
// so a missing projection row and a stray projection row are equally detectable.
export async function checkHome(db: D1Database, now: number) {
  const next = await db
    .prepare(
      `SELECT userId,checkedDay FROM ownerHomeState
    WHERE checkedAt<? ORDER BY checkedAt LIMIT 1`,
    )
    .bind(now - 55 * 60000)
    .first<{ userId: string; checkedDay: string | null }>();
  if (!next) return;
  const { userId, checkedDay } = next;
  const before = checkedDay ? Date.parse(checkedDay + "T00:00:00+07:00") : now + 86400000;
  const row = await db
    .prepare(
      `SELECT
    (SELECT MAX(occurredAt) FROM liveTransactions WHERE userId=?1 AND occurredAt<?2) AS latest,
    (SELECT MAX(date) FROM ownerDailySpending WHERE userId=?1 AND date<?3) AS projected`,
    )
    .bind(userId, before, jakartaDate(before))
    .first<{ latest: number | null; projected: string | null }>();
  const day = [row?.latest == null ? "" : jakartaDate(row.latest), row?.projected ?? ""].sort()[1];
  const mark = db
    .prepare("UPDATE ownerHomeState SET checkedAt=?,checkedDay=? WHERE userId=?")
    .bind(now, day || null, userId);
  if (!day) {
    await mark.run();
    return;
  }
  const start = Date.parse(day + "T00:00:00+07:00");
  const mismatch = await db
    .prepare(
      `WITH actual AS (
    SELECT COUNT(*) AS txCount,COALESCE(SUM(1-t.incoming),0) AS nonIncomingCount,
      COALESCE(SUM(CASE WHEN t.currency='IDR' AND t.incoming=0 AND COALESCE(p."group",'')!='own'
      THEN iif(t.direction='debit',t.amountMinor,-t.amountMinor) ELSE 0 END),0) AS spentMinor
    FROM liveTransactions t LEFT JOIN payees p ON p.userId=t.userId AND p.name=t.payeeKey
    WHERE t.userId=?1 AND t.occurredAt>=?2 AND t.occurredAt<?3
  ) SELECT 1 FROM actual a LEFT JOIN ownerDailySpending d ON d.userId=?1 AND d.date=?4
    WHERE a.txCount<>COALESCE(d.txCount,0) OR a.nonIncomingCount<>COALESCE(d.nonIncomingCount,0)
    OR a.spentMinor<>COALESCE(d.spentMinor,0) OR d.txCount=0`,
    )
    .bind(userId, start, start + 86400000, day)
    .first();
  if (mismatch) await reconcileHome(db, userId);
  await db.batch([
    mark,
    db
      .prepare(
        `INSERT INTO homeChecks(hour,checks,repairs) VALUES(?,1,?)
    ON CONFLICT(hour) DO UPDATE SET checks=checks+1,repairs=repairs+excluded.repairs`,
      )
      .bind(Math.floor(now / 3600000), Number(!!mismatch)),
  ]);
}
