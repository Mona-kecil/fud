import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, test } from "vitest";
import { StoreError } from "../core/commit.ts";
import type { LocalDate } from "../core/model.ts";
import type { Rate, RateCache } from "../core/services.ts";
import { frankfurterFx, type FxFetch } from "./fx.ts";

const saturday = "2026-06-06" as LocalDate;
const today = "2026-06-10" as LocalDate;
const now = Date.parse("2026-06-10T01:00:00Z");

const body = (date: string, rate: string, base = "USD") =>
  `{"amount":1.0,"base":"${base}","date":"${date}","rates":{"IDR":${rate}}}`;

function setup(reply: () => Response | Promise<Response>, broken = false) {
  const asked: string[] = [];
  const stored = new Map<string, Rate>();
  const unserved = new Map<string, number>();
  const fail = Effect.fail(new StoreError({ operation: "rates", detail: "down" }));
  const cache: RateCache = {
    get: (currency, date) =>
      broken ? fail : Effect.sync(() => stored.get(`${currency} ${date}`) ?? null),
    put: (currency, date, rate) =>
      broken ? fail : Effect.sync(() => void stored.set(`${currency} ${date}`, rate)),
    unservedAt: (currency) =>
      broken ? fail : Effect.sync(() => unserved.get(currency) ?? null),
    markUnserved: (currency, at) =>
      broken ? fail : Effect.sync(() => void unserved.set(currency, at)),
  };
  const fetch: FxFetch = async (url) => {
    asked.push(url);
    return reply();
  };
  const fx = frankfurterFx({ fetch, cache });
  const run = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.runPromise(
      TestClock.setTime(now).pipe(Effect.andThen(effect), Effect.provide(TestClock.layer())),
    );
  return {
    asked,
    stored,
    unserved,
    rate: (date: LocalDate, currency = "USD") => run(fx.rate(currency, date)),
    failure: (date: LocalDate) => run(Effect.flip(fx.rate("USD", date))),
  };
}

describe("Frankfurter", () => {
  test("sends a date and a currency, keeps the figure as written and the day it is for", async () => {
    const fx = setup(() => new Response(body("2026-06-05", "18420.50")));
    expect(await fx.rate(saturday)).toEqual({ rate: "18420.50", date: "2026-06-05" });
    expect(fx.asked).toEqual(["https://api.frankfurter.dev/v1/2026-06-06?base=USD&symbols=IDR"]);
  });

  test("asks once for a currency and date", async () => {
    const fx = setup(() => new Response(body("2026-06-05", "18420")));
    await fx.rate(saturday);
    expect(await fx.rate(saturday)).toEqual({ rate: "18420", date: "2026-06-05" });
    expect(fx.asked).toHaveLength(1);
  });

  test("does not keep an older day's rate for a day that is not over", async () => {
    const early = setup(() => new Response(body("2026-06-09", "18000")));
    await early.rate(today);
    expect(early.stored.size).toBe(0);
    const out = setup(() => new Response(body(today, "18100")));
    await out.rate(today);
    expect(out.stored.size).toBe(1);
  });

  test("a broken cache costs a call and blocks nothing", async () => {
    const fx = setup(() => new Response(body("2026-06-05", "18420")), true);
    expect(await fx.rate(saturday)).toMatchObject({ rate: "18420" });
    expect(await fx.rate(saturday)).toMatchObject({ rate: "18420" });
    expect(fx.asked).toHaveLength(2);
  });

  test.each([
    ["a currency it lacks", () => new Response("{}", { status: 404 }), "http"],
    ["another base", () => new Response(body("2026-06-05", "1", "EUR")), "badResponse"],
    ["a zero rate", () => new Response(body("2026-06-05", "0")), "badResponse"],
    ["no JSON", () => new Response("<html>"), "badResponse"],
    ["no network", () => Promise.reject(new TypeError("down")), "network"],
  ] as const)("says unavailable for %s and caches nothing", async (_, reply, reason) => {
    const fx = setup(reply);
    expect(await fx.failure(saturday)).toMatchObject({ _tag: "FxUnavailable", reason });
    expect(fx.stored.size).toBe(0);
  });

  // Today is 2026-06-10, so the thirtieth day back is 2026-05-11.
  test.each([
    ["the day before today", "2026-06-09", "unserved"],
    ["30 days back", "2026-05-11", "unserved"],
    ["a day to come", "2026-06-11", "http"],
  ])("a 404 for %s, then the next ask fails as %s", async (_, date, reason) => {
    const fx = setup(() => new Response("{}", { status: 404 }));
    await fx.failure(date as LocalDate);
    expect(await fx.failure(saturday)).toMatchObject({ reason });
  });

  test("a 404 for an old day asks about yesterday, which tells the date from the currency", async () => {
    // The first day past the thirty that speak for the currency.
    const old = "2026-05-10" as LocalDate;
    const lacking = setup(() => new Response("{}", { status: 404 }));
    expect(await lacking.failure(old)).toMatchObject({ reason: "http", httpStatus: 404 });
    expect(lacking.asked.map((url) => /v1\/([\d-]+)/.exec(url)![1])).toEqual([old, "2026-06-09"]);
    expect(await lacking.failure(old)).toMatchObject({ reason: "unserved" });
    const replies = [new Response("{}", { status: 404 }), new Response(body("2026-06-09", "18000"))];
    const served = setup(() => replies.shift()!);
    expect(await served.failure(old)).toMatchObject({ reason: "http" });
    expect(served.unserved.size).toBe(0);
  });

  test("asks again about an unserved currency only after a week", async () => {
    const fx = setup(() => new Response("{}", { status: 404 }));
    expect(await fx.failure(saturday)).toMatchObject({ reason: "http", httpStatus: 404 });
    expect(await fx.failure(saturday)).toMatchObject({ reason: "unserved" });
    expect(fx.asked).toHaveLength(1);
    fx.unserved.set("USD", now - 7 * 86_400_000);
    await fx.failure(saturday);
    expect(fx.asked).toHaveLength(2);
  });

  // The day's rate may not be out, and that says nothing about the currency.
  test.each([
    ["today", today, 404],
    ["an outage", saturday, 503],
  ] as const)("does not call a currency unserved over %s", async (_, date, status) => {
    const fx = setup(() => new Response("{}", { status }));
    await fx.failure(date);
    await fx.failure(date);
    expect(fx.asked).toHaveLength(2);
  });
});
