// Which mail fud may open: the Gmail search, and the check before a body is fetched.
import type { Sender } from "../core/model.ts";
import type { MailHeaders } from "../core/services.ts";

const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const localPart = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i;
/** What can stand unquoted in a search without opening or closing a group. */
const plainLocalPart = /^[a-z0-9._%+'-]+$/i;

/** A quote, a backslash or a line break could end the phrase and widen the search. */
const searchable = (subject: string) =>
  !/["\\\x00-\x1f\x7f\u2028\u2029]/.test(subject) && /[\p{L}\p{N}]/u.test(subject);

export const senderKey = (sender: Sender) =>
  sender.kind === "domain" ? `domain:${sender.domain}` : `forwarded:${sender.subject}`;

/** Lower case, or null when it is not one plain address. */
function addressOf(value: string): { local: string; domain: string } | null {
  const [local, domain, more] = value.toLowerCase().split("@");
  if (more !== undefined || !local || !domain || value.length > 254) return null;
  return localPart.test(local) && hostname.test(domain) ? { local, domain } : null;
}

export type Window = { readonly from: number; readonly through: number };

/** Null when there is nothing to search: no sender, no search. */
export function searchQuery(
  senders: ReadonlyArray<Sender>,
  mailbox: string,
  window: Window,
): string | null {
  const domains = senders.flatMap((sender) =>
    sender.kind === "domain" && hostname.test(sender.domain) ? [`from:${sender.domain}`] : [],
  );
  const subjects = senders.flatMap((sender) =>
    sender.kind === "forwarded" && searchable(sender.subject)
      ? [`subject:"${sender.subject}"`]
      : [],
  );
  const own = addressOf(mailbox);
  const from = own && plainLocalPart.test(own.local) ? mailbox.toLowerCase() : "me";
  const forwarded = subjects.length ? [`(in:sent from:${from} {${subjects.join(" ")}})`] : [];
  const terms = [...domains, ...forwarded];
  if (!terms.length) return null;
  // Gmail counts whole seconds. The edges are widened and `internalDate` is checked.
  const after = Math.floor(window.from / 1000) - 1;
  const before = Math.ceil(window.through / 1000);
  return `{${terms.join(" ")}} after:${after} before:${before} -in:spam -in:trash`;
}

/**
 * The text of an Authentication-Results header as clauses. Comments go, and quoted strings
 * become a plain word, since both can hold what the sender wrote, semicolons included.
 * Null when one never closes, or closes nothing.
 */
function clauses(value: string): string[] | null {
  const parts: string[] = [""];
  let comment = 0;
  let quoted = false;
  for (let at = 0; at < value.length; at++) {
    const char = value[at]!;
    if (char === "\\" && (quoted || comment > 0)) at++;
    else if (quoted) quoted = char !== '"';
    else if (char === "(") comment++;
    else if (comment > 0) {
      // A comment parts what stands on either side of it.
      if (char === ")" && --comment === 0) parts[parts.length - 1] += " ";
    } else if (char === '"') {
      quoted = true;
      parts[parts.length - 1] += "q";
    } else if (char === ")") return null;
    else if (char === ";") parts.push("");
    else parts[parts.length - 1] += char;
  }
  return comment > 0 || quoted
    ? null
    : parts.map((part) => part.replace(/\s+/g, " ").trim().toLowerCase());
}

const gmailServer = /^mx\.google\.com(?: 1)?$/;
const methodResult = /^([a-z0-9-]+) ?= ?([a-z]+)(?= |$)/;
const properties = {
  from: / header\.from=([^ ]+)/,
  d: / header\.d=([^ ]+)/,
  i: / header\.i=([^ ]+)/,
};
/** The DMARC results that say nothing about the sender. */
const noVerdict = new Set(["none", "temperror", "permerror"]);

const within = (name: string, parent: string) => name === parent || name.endsWith(`.${parent}`);

/**
 * Only the topmost header counts: Gmail's server writes its own above what the message came
 * with. DMARC decides when it has a verdict, and it must pass for the address's domain.
 * Without one, a DKIM pass counts when its signer is the address's domain or a parent of it,
 * and no higher than the listed domain.
 */
export function authenticated(
  headers: MailHeaders["headers"],
  domain: string,
  listed = domain,
): boolean {
  const top = headers.find((header) => header.name === "authentication-results");
  const [server, ...results] = (top && clauses(top.value)) || [];
  if (server === undefined || !gmailServer.test(server)) return false;
  const of = (method: string) =>
    results.flatMap((clause) => {
      const found = methodResult.exec(clause);
      if (found?.[1] !== method) return [];
      const property = (name: keyof typeof properties) =>
        properties[name].exec(clause)?.[1] ?? null;
      return [{ result: found[2]!, property }];
    });
  const dmarc = of("dmarc").filter(({ result }) => !noVerdict.has(result));
  if (dmarc.length) {
    const [only] = dmarc;
    const aligned = only!.property("from");
    return (
      dmarc.length === 1 &&
      only!.result === "pass" &&
      aligned !== null &&
      hostname.test(aligned) &&
      within(domain, aligned)
    );
  }
  return of("dkim").some(({ result, property }) => {
    if (result !== "pass") return false;
    const identity = property("i");
    return [property("d"), identity?.slice(identity.lastIndexOf("@") + 1)].some(
      (signer) => !!signer && within(domain, signer) && within(signer, listed),
    );
  });
}

export type Admission =
  | { readonly kind: "admitted"; readonly from: string; readonly subject: string }
  /** `failed` names the domain when a sender matched and its check did not pass. */
  | { readonly kind: "refused"; readonly failed: string | null };

const refused = (failed: string | null = null): Admission => ({ kind: "refused", failed });

// A display name in quotes may hold angle brackets. Each turn takes one character or one
// quoted run, so a long name cannot make the match backtrack.
const bracketed = /^((?:"(?:[^"\\]|\\.)*"|[^"<>])*)<\s*([^<>\s"]+)\s*>$/;
const quotedRun = /"(?:[^"\\]|\\.)*"/g;

/** The one address of a `From` header, after any display name. */
function sentBy(value: string) {
  if (/[\r\n]/.test(value)) return null;
  const text = value.trim();
  if (!text.includes("<")) return addressOf(text);
  const [, name = "", address] = bracketed.exec(text) ?? [];
  // An "@" and a "," outside quotes are two addresses, not a name.
  const bare = name.replace(quotedRun, "");
  if (address === undefined || (bare.includes("@") && bare.includes(","))) return null;
  return addressOf(address);
}

export function admit(
  senders: ReadonlyArray<Sender>,
  mail: MailHeaders,
  { mailbox, from, through }: Window & { readonly mailbox: string },
): Admission {
  if (mail.receivedAt < from || mail.receivedAt >= through) return refused();
  if (mail.labels.some((label) => label === "SPAM" || label === "TRASH" || label === "DRAFT"))
    return refused();
  const all = (name: string) => mail.headers.filter((header) => header.name === name);
  const [sender, anotherSender] = all("from");
  const [subjectHeader, anotherSubject] = all("subject");
  if (!sender || anotherSender || anotherSubject) return refused();
  const address = sentBy(sender.value);
  if (!address) return refused();
  const subject = subjectHeader?.value ?? "";
  const written = `${address.local}@${address.domain}`;
  const admitted: Admission = { kind: "admitted", from: written, subject };

  const own = written === mailbox.toLowerCase();
  if (
    own &&
    senders.some((entry) => entry.kind === "forwarded" && entry.subject === subject)
  )
    return mail.labels.includes("SENT") ? admitted : refused(address.domain);

  // Of a listed domain and its listed parent, the parent allows more signers.
  const [listed] = senders
    .flatMap((entry) =>
      entry.kind === "domain" && hostname.test(entry.domain) && within(address.domain, entry.domain)
        ? [entry.domain]
        : [],
    )
    .sort((a, b) => a.length - b.length);
  if (listed === undefined) return refused();
  return authenticated(mail.headers, address.domain, listed) ? admitted : refused(listed);
}
