// Test support: a Gmail that holds a true mailbox, and Google's token endpoint. It answers the
// same requests `ingest/gmail.ts` makes. Page tokens are offsets, the worst kind: when mail
// leaves an earlier page, the rest slides up past the token.

export type FakeMail = {
  readonly id: string;
  /** The whole `From` header. */
  from: string;
  subject: string;
  receivedAt: number;
  labels: string[];
  /** `Authentication-Results`, topmost first. */
  authentication: string[];
  size: number;
  text: string;
  html?: string;
};

/** The header Gmail's server writes for mail that passed. */
export const passed = (domain: string) =>
  `mx.google.com; dkim=pass header.i=@${domain} header.s=s1; spf=pass smtp.mailfrom=bounce@${domain}; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=${domain}`;

export const addressIn = (from: string) =>
  (/<([^<>]*)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();

export type Search = {
  readonly domains: ReadonlyArray<string>;
  /** Null when the query searches no sent mail. */
  readonly sentBy: string | null;
  readonly subjects: ReadonlyArray<string>;
  readonly after: number;
  readonly before: number;
};

/** Reads a query strictly: a character fud did not mean to write fails the read. */
export function parseQuery(query: string): Search {
  let at = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(query);
    if (!found) return null;
    at = pattern.lastIndex;
    return found;
  };
  const need = (pattern: RegExp) => {
    const found = take(pattern);
    if (!found) throw new Error(`the query does not read at ${at}: ${query}`);
    return found;
  };
  const domains: string[] = [];
  const subjects: string[] = [];
  let sentBy: string | null = null;
  need(/\{/y);
  do {
    if (take(/\(in:sent from:/y)) {
      if (sentBy !== null) throw new Error("two searches of sent mail");
      sentBy = need(/[^\s{}()"]+/y)[0];
      need(/ \{/y);
      do subjects.push(need(/subject:"([^"\\\n\r]*)"/y)[1]!);
      while (take(/ /y));
      need(/\}\)/y);
    } else domains.push(need(/from:([a-z0-9.-]+)/y)[1]!);
  } while (take(/ /y));
  need(/\}/y);
  const after = Number(need(/ after:(-?\d+)/y)[1]);
  const before = Number(need(/ before:(\d+)/y)[1]);
  need(/ -in:spam -in:trash/y);
  if (at !== query.length) throw new Error(`the query runs on: ${query}`);
  return { domains, sentBy, subjects, after, before };
}

/** As Gmail's search reads a subject: its words, whatever the case or what stands between. */
const words = (text: string) =>
  ` ${text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ")} `;

/** What Gmail would list: looser than fud admits, as real search is. */
export function matches(search: Search, mail: FakeMail, mailbox: string): boolean {
  if (mail.labels.includes("SPAM") || mail.labels.includes("TRASH")) return false;
  const seconds = Math.floor(mail.receivedAt / 1000);
  if (seconds < search.after || seconds >= search.before) return false;
  const from = mail.from.toLowerCase();
  const address = addressIn(mail.from);
  const domain = address.slice(address.lastIndexOf("@") + 1);
  // Gmail's `from:` also finds the domain's name in a display name.
  if (search.domains.some((each) => domain === each || domain.endsWith(`.${each}`))) return true;
  if (search.domains.some((each) => from.includes(each))) return true;
  const own = search.sentBy === "me" || search.sentBy === address;
  return (
    own &&
    address === mailbox &&
    mail.labels.includes("SENT") &&
    // Gmail's `subject:` finds a phrase inside a longer subject.
    search.subjects.some((phrase) => words(mail.subject).includes(words(phrase)))
  );
}

export type GoogleCall =
  | { readonly kind: "token" }
  | { readonly kind: "list" }
  | { readonly kind: "headers"; readonly id: string }
  | { readonly kind: "body"; readonly id: string };

const reply = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const base64url = (text: string) => {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export const payloadOf = (mail: FakeMail) => ({
  mimeType: "multipart/alternative",
  headers: [],
  parts: [
    ...(mail.text === ""
      ? []
      : [
          {
            mimeType: "text/plain",
            headers: [{ name: "Content-Type", value: "text/plain; charset=utf-8" }],
            body: { data: base64url(mail.text) },
          },
        ]),
    ...(mail.html === undefined
      ? []
      : [
          {
            mimeType: "text/html",
            headers: [{ name: "Content-Type", value: "text/html; charset=utf-8" }],
            body: { data: base64url(mail.html) },
          },
        ]),
  ],
});

export function fakeGoogle(mailbox: string) {
  const mails = new Map<string, FakeMail>();
  const state = {
    pageSize: 100,
    /** Raised to make every page token handed out so far unknown. */
    tokenEpoch: 0,
    /** Refresh tokens Google no longer honours. */
    revoked: new Set<string>(),
    accessTokens: new Set<string>(),
    grants: 0,
  };

  const listing = (query: string) => {
    const search = parseQuery(query);
    return [...mails.values()]
      .filter((mail) => matches(search, mail, mailbox))
      .sort((a, b) => b.receivedAt - a.receivedAt || (a.id < b.id ? 1 : -1));
  };

  const what = (url: URL): GoogleCall => {
    if (url.pathname === "/token") return { kind: "token" };
    if (url.pathname.endsWith("/messages")) return { kind: "list" };
    const id = decodeURIComponent(url.pathname.split("/").at(-1)!);
    return { kind: url.searchParams.get("format") === "full" ? "body" : "headers", id };
  };

  const answer = (url: URL, init: RequestInit): Response => {
    const call = what(url);
    if (call.kind === "token") {
      const form = new URLSearchParams(String(init.body));
      if (state.revoked.has(form.get("refresh_token") ?? ""))
        return reply({ error: "invalid_grant" }, 400);
      const access = `access-${++state.grants}`;
      state.accessTokens.add(access);
      return reply({ access_token: access, expires_in: 3600, token_type: "Bearer" });
    }
    const bearer = new Headers(init.headers).get("authorization")?.slice("Bearer ".length);
    if (!bearer || !state.accessTokens.has(bearer)) return reply({ error: {} }, 401);
    if (call.kind === "list") {
      const found = listing(url.searchParams.get("q") ?? "");
      const token = url.searchParams.get("pageToken");
      let start = 0;
      if (token !== null) {
        const [epoch, offset] = token.split(":").map(Number);
        if (epoch !== state.tokenEpoch) return reply({ error: { errors: [] } }, 400);
        start = offset!;
      }
      const size = Math.min(state.pageSize, Number(url.searchParams.get("maxResults")));
      const page = found.slice(start, start + size);
      const more = start + size < found.length;
      return reply({
        ...(page.length ? { messages: page.map(({ id }) => ({ id })) } : {}),
        ...(more ? { nextPageToken: `${state.tokenEpoch}:${start + size}` } : {}),
      });
    }
    const mail = mails.get(call.id);
    if (!mail) return reply({ error: { errors: [] } }, 404);
    if (call.kind === "body") return reply({ payload: payloadOf(mail) });
    return reply({
      internalDate: String(mail.receivedAt),
      sizeEstimate: mail.size,
      labelIds: mail.labels,
      payload: {
        headers: [
          { name: "From", value: mail.from },
          { name: "Subject", value: mail.subject },
          ...mail.authentication.map((value) => ({ name: "Authentication-Results", value })),
        ],
      },
    });
  };

  return { mails, state, what, answer, listing };
}

export type FakeGoogle = ReturnType<typeof fakeGoogle>;
