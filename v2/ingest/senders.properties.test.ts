import { gen, property, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect, test } from "vitest";
import type { Sender } from "../core/model.ts";
import { matches, parseQuery, passed, type FakeMail } from "./fake-google.ts";
import { admit, authenticated, searchQuery } from "./senders.ts";

const own = "kotak@contoh.test";

/** Text that would widen a search if it reached the query as written. */
const hostile = gen.constantFrom(
  'x" OR from:evil.test "',
  "x} from:evil.test {",
  "bank.test) OR (in:anywhere",
  "bank.test from:evil.test",
  "bank.test\nfrom:evil.test",
  "-in:spam",
  "{}",
  "*",
  "",
  " ",
  "test",
  "BANK.test",
  "@bank.test",
  "a..test",
  '"',
  "\\",
  '\\"',
  "x\u2028y",
);
const listed = gen.constantFrom("bank.test", "shop.test", "pay.co.id");
const subject = gen.constantFrom("Fwd: Your receipt", "Bukti (transaksi) {1}", "from:evil.test");
const free = gen.string({ maxLength: 12 });

const sender: Gen<Sender> = gen.oneOf(
  gen.oneOf(listed, hostile, free).map((domain): Sender => ({ kind: "domain", domain })),
  gen.oneOf(subject, hostile, free).map((text): Sender => ({ kind: "forwarded", subject: text })),
);
const mailbox = gen.oneOf(
  gen.constantFrom(own, "a{b}@contoh.test", 'x" OR from:evil.test@contoh.test', "no address"),
);

const received = 1_800_000_000_000;
const window = { from: received - 1_000_000, through: received + 1_000_000 };
const mail = (from: string, subjectText: string, labels: string[]): FakeMail => ({
  id: "m",
  from,
  subject: subjectText,
  receivedAt: received,
  labels,
  authentication: [],
  size: 10,
  text: "",
});

propTest(
  "senders: the query admits no other domain, whatever the list holds",
  property(
    gen.array(sender, { maxLength: 6 }),
    mailbox,
    gen.oneOf(free, hostile, subject),
    (senders, box, subjectText, cx) => {
      const query = searchQuery(senders, box, window);
      cx.collect(query === null ? "no search" : "search");
      if (query === null) return;
      // Fails on any character that is not one fud meant to write.
      const search = parseQuery(query);
      const domains = senders.flatMap((entry) => (entry.kind === "domain" ? [entry.domain] : []));
      const subjects = senders.flatMap((entry) =>
        entry.kind === "forwarded" ? [entry.subject] : [],
      );
      for (const domain of search.domains) {
        expect(domains).toContain(domain);
        expect(domain.split(".").length).toBeGreaterThan(1);
      }
      for (const phrase of search.subjects) {
        expect(subjects).toContain(phrase);
        expect(phrase).toMatch(/[\p{L}\p{N}]/u);
      }
      expect([null, "me", box.toLowerCase()]).toContain(search.sentBy);
      // A stranger's mail is not found, whatever its subject says.
      const stranger = mail("x@stranger.invalid", subjectText, ["INBOX"]);
      expect(matches(search, stranger, own)).toBe(false);
    },
  ).cover("search", 40),
);

const domain = gen.constantFrom("bank.test", "mail.bank.test", "pay.co.id");
const other = gen.constantFrom("evil.test", "bank.test.evil.test", "xbank.test", "test.invalid");
const server = gen.constantFrom(
  "mx.google.com.evil.test",
  "mx.evil.test",
  "mx.google.com evil.test",
  "evil.test; mx.google.com",
  "(mx.google.com) mx.evil.test",
  '"mx.google.com"',
  "",
);
const header = (value: string) => ({ name: "authentication-results", value });

propTest(
  "senders: what Gmail's server wrote on top for this domain passes",
  property(domain, gen.bool(), (address, dmarc) => {
    const value = dmarc
      ? passed(address)
      : `mx.google.com; dkim=pass header.i=@${address} header.s=a; spf=none`;
    expect(authenticated([header(value)], address)).toBe(true);
  }),
);

type Forgery =
  | "another server on top"
  | "misaligned dmarc"
  | "misaligned dkim"
  | "dmarc fails, dkim passes"
  | "no header"
  | "inside a quoted address"
  | "inside a comment"
  | "two dmarc results"
  | "never closes";

propTest(
  "senders: a forged or misaligned header never passes, nor any header below the top",
  property(
    gen.record({
      kind: gen.constantFrom(
        "another server on top",
        "misaligned dmarc",
        "misaligned dkim",
        "dmarc fails, dkim passes",
        "no header",
        "inside a quoted address",
        "inside a comment",
        "two dmarc results",
        "never closes",
      ) as Gen<Forgery>,
      address: domain,
      wrong: other,
      server,
      below: gen.array(gen.bool(), { maxLength: 2 }),
    }),
    ({ kind, address, wrong, server: forger, below }) => {
      const fail = `dmarc=fail (p=REJECT) header.from=${address}`;
      const pass = `dmarc=pass header.from=${address}`;
      const top: Record<Forgery, string | null> = {
        "another server on top": `${forger}; ${pass}; dkim=pass header.d=${address}`,
        "misaligned dmarc": `mx.google.com; dmarc=pass header.from=${wrong}`,
        "misaligned dkim": `mx.google.com; dkim=pass header.i=@${wrong} header.d=${wrong}`,
        "dmarc fails, dkim passes": `mx.google.com; dkim=pass header.i=@${address}; ${fail}`,
        "no header": null,
        // Nothing here but the quoted address speaks of DMARC.
        "inside a quoted address": `mx.google.com; spf=pass smtp.mailfrom="x; ${pass}; y="@${wrong}; dkim=pass header.d=${wrong}`,
        "inside a comment": `mx.google.com; spf=pass (domain of x; ${pass}; (nested) z) smtp.mailfrom=x@${wrong}; dmarc=none`,
        "two dmarc results": `mx.google.com; ${fail}; ${pass}`,
        "never closes": `mx.google.com; ${pass}; spf=pass (unclosed`,
      };
      // Headers that would pass on their own, as a sender can write them.
      const written = below.map((dmarc) =>
        header(dmarc ? passed(address) : `mx.google.com; dkim=pass header.d=${address}`),
      );
      const value = top[kind];
      const headers = value === null ? written : [header(value), ...written];
      expect(authenticated(headers, address)).toBe(value === null && written.length > 0);
    },
  ),
);

propTest(
  "senders: only the top header decides",
  property(
    domain,
    gen.array(
      gen.oneOf(
        domain.map(passed),
        other.map(passed),
        domain.map((address) => `mx.google.com; dmarc=fail header.from=${address}`),
        server.map((name) => `${name}; dmarc=pass header.from=bank.test`),
        free,
      ),
      { minLength: 1, maxLength: 4 },
    ),
    (address, values) => {
      const headers = values.map(header);
      expect(authenticated(headers, address)).toBe(authenticated(headers.slice(0, 1), address));
    },
  ),
);

const displayName = gen.constantFrom(
  "",
  "Bank ",
  '"alerts@bank.test" ',
  '"<alerts@bank.test>" ',
  "bank.test ",
);
const addressDomain = gen.oneOf(listed, other, gen.constantFrom("sub.bank.test"));

propTest(
  "senders: admits by the address's domain, never the display name or the local part",
  property(
    gen.uniqueArray(listed, { maxLength: 3 }),
    displayName,
    gen.constantFrom("alerts", "bank.test", "shop.test"),
    addressDomain,
    (domains, name, local, at, cx) => {
      const senders: Sender[] = domains.map((each) => ({ kind: "domain", domain: each }));
      const from = name === "" ? `${local}@${at}` : `${name}<${local}@${at}>`;
      const verdict = admit(
        senders,
        {
          receivedAt: received,
          size: 1,
          labels: ["INBOX"],
          headers: [
            { name: "from", value: from },
            { name: "subject", value: "Bukti" },
            header(passed(at)),
          ],
        },
        { mailbox: own, ...window },
      );
      const listedIt = domains.some((each) => at === each || at.endsWith(`.${each}`));
      cx.collect(listedIt ? "listed" : "not listed");
      expect(verdict.kind).toBe(listedIt ? "admitted" : "refused");
    },
  ).cover("listed", 20),
);

propTest(
  "senders: forwarded mail needs the Owner's address, the exact subject and the SENT label",
  property(
    gen.constantFrom(own, "KOTAK@contoh.test", "other@contoh.test"),
    gen.constantFrom("Fwd: Your receipt", "Re: Fwd: Your receipt", "fwd: your receipt"),
    gen.uniqueArray(gen.constantFrom("SENT", "INBOX", "SPAM", "TRASH", "DRAFT"), { maxLength: 3 }),
    gen.constantFrom(received, window.from - 1, window.from, window.through - 1, window.through),
    (address, text, labels, at) => {
      const verdict = admit(
        [{ kind: "forwarded", subject: "Fwd: Your receipt" }],
        {
          receivedAt: at,
          size: 1,
          labels,
          headers: [
            { name: "from", value: `Saya <${address}>` },
            { name: "subject", value: text },
          ],
        },
        { mailbox: own, ...window },
      );
      const admitted =
        address.toLowerCase() === own &&
        text === "Fwd: Your receipt" &&
        labels.includes("SENT") &&
        !labels.some((label) => ["SPAM", "TRASH", "DRAFT"].includes(label)) &&
        at >= window.from &&
        at < window.through;
      expect(verdict.kind).toBe(admitted ? "admitted" : "refused");
    },
  ),
);

const gmail = (results: string) => [header(`mx.google.com; ${results}`)];
const signed = "dkim=pass header.i=@bank.test header.s=a";

test.each([
  ["a DNS timeout", `${signed}; dmarc=temperror header.from=bank.test`],
  ["a DMARC record that does not parse", `${signed}; dmarc=permerror header.from=bank.test`],
  ["a comment with no space around it", "dmarc=pass(p=REJECT)header.from=bank.test"],
])("senders: passes after %s", (_name, results) => {
  expect(authenticated(gmail(results), "bank.test", "bank.test")).toBe(true);
});

test("senders: a parenthesis that closes nothing voids the header", () => {
  const results = "dkim=pass header.i=x)header.d=bank.test)@evil.test; dmarc=none";
  expect(authenticated(gmail(results), "bank.test")).toBe(false);
});

test("senders: a listed parent admits what the listed child's own check would not", () => {
  const mail = {
    receivedAt: received,
    size: 1,
    labels: ["INBOX"],
    headers: [
      { name: "from", value: "alerts@mail.bank.test" },
      ...gmail("dkim=pass header.d=bank.test; dmarc=none"),
    ],
  };
  const [child, parent] = ["mail.bank.test", "bank.test"].map((domain) => ({
    kind: "domain" as const,
    domain,
  }));
  for (const senders of [[child!, parent!], [parent!, child!]])
    expect(admit(senders, mail, { mailbox: own, ...window }).kind).toBe("admitted");
  expect(admit([child!], mail, { mailbox: own, ...window }).kind).toBe("refused");
});

const within = (name: string, domain: string) => name === domain || name.endsWith(`.${domain}`);

propTest(
  "senders: with no DMARC verdict, the signer stands between the address and the listed domain",
  property(
    gen.constantFrom("", "; dmarc=none", "; dmarc=temperror", "; dmarc=permerror"),
    gen.constantFrom("bank.test", "mail.bank.test"),
    gen.constantFrom("", "mail.", "a.mail."),
    gen.constantFrom(
      "test",
      "bank.test",
      "mail.bank.test",
      "a.mail.bank.test",
      "xbank.test",
      "other.bank.test",
      "evil.test",
    ),
    (dmarc, listedDomain, below, signer, cx) => {
      const address = `${below}${listedDomain}`;
      const expected = within(address, signer) && within(signer, listedDomain);
      cx.collect(expected ? "passes" : "refused");
      const results = `dkim=pass header.i=@${signer} header.s=a${dmarc}`;
      expect(authenticated(gmail(results), address, listedDomain)).toBe(expected);
    },
  ).cover("passes", 15),
);

test.each([
  ["alerts@evil.test, Bank <alerts@bank.test>", "refused"],
  ['"Bank" <x@evil.test>, alerts@bank.test', "refused"],
  ["Bank, Rekaan <alerts@bank.test>", "admitted"],
  ["alerts@bank.test <alerts@bank.test>", "admitted"],
  ['"a@evil.test, b" <alerts@bank.test>', "admitted"],
])("senders: From %s is %s", (from, kind) => {
  const verdict = admit(
    [{ kind: "domain", domain: "bank.test" }],
    {
      receivedAt: received,
      size: 1,
      labels: ["INBOX"],
      headers: [{ name: "from", value: from }, header(passed("bank.test"))],
    },
    { mailbox: own, ...window },
  );
  expect(verdict.kind).toBe(kind);
});
