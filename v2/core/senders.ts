import type { Sender } from "./model.ts";

const domain = (name: string): Sender => ({ kind: "domain", domain: name });
const forwarded = (subject: string): Sender => ({ kind: "forwarded", subject });

/**
 * The seed list. An Owner edits their own copy. A domain joins when V1 reads it, or when the
 * company's own site says it mails from that domain and the domain publishes DMARC.
 */
export const defaultSenders: ReadonlyArray<Sender> = [
  // V1 reads these.
  domain("bca.co.id"),
  domain("klikbca.com"),
  domain("grab.com"),
  forwarded("Fwd: Your receipt from Apple."),
  forwarded("Fwd: Your invoice from Apple."),
  // bankmandiri.co.id: "the email is from noreply.livin@bankmandiri.co.id".
  domain("bankmandiri.co.id"),
  // cimbniaga.co.id: "Email resmi dari alamat email berikut: noreply@cimbniaga.co.id".
  domain("cimbniaga.co.id"),
  // gopay.co.id names merchant.no-reply@gojek.com and gopaymerchant-noreply@gopay.co.id.
  domain("gojek.com"),
  domain("gopay.co.id"),
];
