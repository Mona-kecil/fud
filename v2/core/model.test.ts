import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import { Sender, Settings } from "./model.ts";
import { defaultSettings } from "./commit.ts";

const sender = Schema.is(Sender);
const settings = Schema.is(Settings);

describe("senders", () => {
  test.each(["bca.co.id", "klikbca.com", "a-b.example.test", "xn--rekaan-9ta.xn--p1ai"])(
    "%s is a domain",
    (domain) => {
      expect(sender({ kind: "domain", domain })).toBe(true);
    },
  );

  test.each(["", "BCA.co.id", "localhost", "a@bca.co.id", "bca.co.id ", "bca..id", "-bca.id", 'b"ca.id', "bca.co.id) OR (from:x.id"])(
    "%j is no domain",
    (domain) => {
      expect(sender({ kind: "domain", domain })).toBe(false);
    },
  );

  test.each(["Fwd: Your receipt from Apple.", "Fwd: Here's your e-receipt", "Fwd: Struk Rp 5.000", "a".repeat(200)])(
    "%j is a subject",
    (subject) => {
      expect(sender({ kind: "forwarded", subject })).toBe(true);
    },
  );

  test.each(["", 'Fwd: "receipt"', "Fwd: \u201creceipt\u201d", "Fwd:\nreceipt", "Fwd:\treceipt", "a\u0000b", "Fwd: receipt\\", "   ", "a".repeat(201)])(
    "%j is no subject",
    (subject) => {
      expect(sender({ kind: "forwarded", subject })).toBe(false);
    },
  );

  test("an Owner keeps at most 50", () => {
    const many = (count: number) => ({
      ...defaultSettings,
      senders: Array.from({ length: count }, (_, n) => ({
        kind: "domain" as const,
        domain: `s${n}.test`,
      })),
    });
    expect(settings(many(50))).toBe(true);
    expect(settings(many(51))).toBe(false);
  });

  test("the seed list passes", () => {
    expect(settings(defaultSettings)).toBe(true);
  });
});
