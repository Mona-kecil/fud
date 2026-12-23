// The pure steps of a job, run once over a made-up email while the Worker starts. A fresh
// isolate compiles them there, where Cloudflare allows a second, and not inside a job's 10 ms.
// Nothing here may wait, ask for the time or draw a random number: global scope allows none.
import { defaultSettings, type Edit } from "../core/commit.ts";
import { readMime } from "./gmail.ts";
import { htmlToText } from "./html.ts";
import { planRecord, type GmailSource } from "./plan.ts";
import { hide } from "./redact.ts";
import { admit, searchQuery } from "./senders.ts";

const html = `<html><head><style>td{padding:2px}</style></head><body><table>
<tr><td>Total</td><td>IDR 1.000,00</td></tr><tr><td>Ref</td><td>123456789012</td></tr>
<tr><td>Penerima</td><td>Toko Contoh</td></tr></table></body></html>`;

/** The edits the made-up email would make. */
export function warm(): ReadonlyArray<Edit> {
  const mailbox = "warm@example.test";
  const address = "alerts@example.test";
  const receivedAt = 1_760_000_000_000;
  const window = { from: 0, through: receivedAt + 1 };
  const senders = [{ kind: "domain" as const, domain: "example.test" }];

  searchQuery(senders, mailbox, window);
  admit(
    senders,
    {
      receivedAt,
      size: html.length,
      labels: ["INBOX"],
      headers: [
        { name: "from", value: `"Bank" <${address}>` },
        { name: "subject", value: "Bukti" },
        {
          name: "authentication-results",
          value:
            "mx.google.com; dkim=pass header.i=@example.test; dmarc=pass (p=NONE) header.from=example.test",
        },
      ],
    },
    { mailbox, ...window },
  );
  readMime({
    mimeType: "text/html",
    headers: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
    body: { data: btoa(html) },
  });

  const hidden = hide({ from: address, subject: "Bukti", text: htmlToText(html) });
  const { items, redacted } = hidden.reveal([
    {
      amountText: "IDR 1.000,00",
      feeText: null,
      totalText: null,
      statedIdrText: null,
      dateText: null,
      timeText: null,
      direction: "out",
      parties: [{ text: "Toko Contoh", role: "payee" }],
      accountText: null,
      referenceText: "123456789012",
      bankTransfer: false,
      suggestedCategoryId: null,
      categorySure: false,
      itemText: null,
      note: null,
    },
  ]);
  const source: GmailSource = {
    kind: "gmail",
    mailbox,
    messageId: "warm",
    from: address,
    subject: "Bukti",
    receivedAt,
  };
  return planRecord({
    sourceId: "warm",
    source,
    reading: {
      extraction: { model: "gemini@warm", promptVersion: "warm", extractedAt: 0, items },
      redacted,
    },
    ledger: {
      basis: {
        head: 0,
        settings: defaultSettings,
        categories: [],
        accounts: [],
        taxYears: [],
      },
      nearby: { rows: [], payees: [] },
      sources: [],
    },
    rates: new Map(),
    transactionId: () => "warm",
    now: receivedAt,
  });
}
