import { boundedJson } from "./bounded-json";
import type { EmailPayload } from "../domain/emailPayload";
import { receiptTerms } from "../domain/receipt";
import { emailSources, generalSubject, type EmailSourceId } from "../domain/gmail";

export const gmailScope = "https://www.googleapis.com/auth/gmail.readonly";
const api = "https://gmail.googleapis.com/gmail/v1/users/me";
const maxBodyBytes = 256 * 1024;

export class GoogleError extends Error {
  constructor(readonly code: "temporary" | "reconnect" | "page" | "format") {
    super(`Gmail ${code}`);
  }
}

export type GoogleTokens = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
};
export type ReceiptFilter = {
  sources: readonly EmailSourceId[];
  mailbox: string;
  from: number;
  through: number;
};

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new GoogleError("format");
  return Object.fromEntries(Object.entries(value));
}

async function json(response: Response, limit: number): Promise<unknown> {
  try {
    return await boundedJson(response, limit);
  } catch {
    throw new GoogleError("format");
  }
}

export async function googleTokens(
  clientId: string,
  clientSecret: string,
  grant: { code: string; verifier: string; redirectUri: string } | { refreshToken: string },
): Promise<GoogleTokens> {
  const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret });
  if ("code" in grant) {
    body.set("grant_type", "authorization_code");
    body.set("code", grant.code);
    body.set("code_verifier", grant.verifier);
    body.set("redirect_uri", grant.redirectUri);
  } else {
    body.set("grant_type", "refresh_token");
    body.set("refresh_token", grant.refreshToken);
  }
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const data = record(await json(response, 32 * 1024));
  if (!response.ok)
    throw new GoogleError(data.error === "invalid_grant" ? "reconnect" : "temporary");
  if (
    typeof data.access_token !== "string" ||
    !data.access_token ||
    data.access_token.length > 8192 ||
    typeof data.expires_in !== "number" ||
    !Number.isFinite(data.expires_in) ||
    data.expires_in <= 0 ||
    data.expires_in > 86_400 ||
    typeof data.token_type !== "string" ||
    data.token_type.toLowerCase() !== "bearer" ||
    (data.refresh_token !== undefined &&
      (typeof data.refresh_token !== "string" ||
        !data.refresh_token ||
        data.refresh_token.length > 8192))
  )
    throw new GoogleError("format");
  if (
    ("code" in grant || data.scope !== undefined) &&
    (typeof data.scope !== "string" || !data.scope.split(" ").includes(gmailScope))
  )
    throw new GoogleError("reconnect");
  return {
    accessToken: data.access_token,
    ...(typeof data.refresh_token === "string" ? { refreshToken: data.refresh_token } : {}),
    expiresAt: Date.now() + data.expires_in * 1000,
  };
}

export async function revokeGoogleToken(token: string) {
  try {
    const response = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok || response.status === 400;
  } catch {
    return false;
  }
}

async function gmail(token: string, url: URL) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401) throw new GoogleError("reconnect");
  if (response.status === 403) {
    const failure = record(record(await json(response, 32 * 1024)).error);
    const denied =
      Array.isArray(failure.errors) &&
      failure.errors.some((value: unknown) => {
        const reason = record(value).reason;
        return reason === "insufficientPermissions" || reason === "authError";
      });
    throw new GoogleError(denied ? "reconnect" : "temporary");
  }
  if (response.status === 404) return null;
  if (response.status === 400 && url.searchParams.has("pageToken")) throw new GoogleError("page");
  if (!response.ok) throw new GoogleError("temporary");
  return response;
}

export async function gmailAddress(token: string): Promise<string> {
  const url = new URL(`${api}/profile`);
  url.searchParams.set("fields", "emailAddress");
  const response = await gmail(token, url);
  if (!response) throw new GoogleError("reconnect");
  const profile = record(await json(response, 8192));
  if (
    typeof profile.emailAddress !== "string" ||
    !/^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d.-]+$/i.test(profile.emailAddress) ||
    profile.emailAddress.length > 254
  )
    throw new GoogleError("format");
  return profile.emailAddress.toLowerCase();
}

function receiptQuery(filter: ReceiptFilter) {
  const branches = emailSources
    .filter(({ id }) => filter.sources.includes(id))
    .map((source) => {
      const subjects = source.subjects.map((subject) => `subject:"${subject}"`).join(" ");
      return `(${source.sender === null ? `in:sent from:${filter.mailbox}` : `from:${source.sender}`} {${subjects}})`;
    });
  if (filter.sources.includes("receipts")) {
    const terms = receiptTerms.map((term) => `subject:"${term}"`).join(" ");
    branches.push(`({${terms}} -in:sent -in:drafts smaller:${maxBodyBytes + 1})`);
  }
  // Widen second-grained search edges; metadata enforces the exact millisecond window.
  return `{${branches.join(" ")}} after:${Math.floor(filter.from / 1000) - 1} before:${Math.ceil(filter.through / 1000)} -in:spam -in:trash`;
}

export async function receiptPage(token: string, filter: ReceiptFilter, pageToken: string | null) {
  const url = new URL(`${api}/messages`);
  url.searchParams.set("q", receiptQuery(filter));
  url.searchParams.set("maxResults", "10");
  url.searchParams.set("includeSpamTrash", "false");
  url.searchParams.set("fields", "messages(id),nextPageToken");
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  const response = await gmail(token, url);
  if (!response) throw new GoogleError("temporary");
  // Gmail omits the body when an empty search has no fields selected by this mask.
  if (response.status === 204) return { ids: [], nextPageToken: null };
  const page = record(await json(response, 64 * 1024));
  if (page.messages !== undefined && !Array.isArray(page.messages)) throw new GoogleError("format");
  const ids = (page.messages ?? []).map((message: unknown) => {
    const { id } = record(message);
    if (typeof id !== "string" || !/^[a-z\d_-]{1,128}$/i.test(id)) throw new GoogleError("format");
    return id;
  });
  if (
    ids.length > 10 ||
    (page.nextPageToken !== undefined && typeof page.nextPageToken !== "string")
  )
    throw new GoogleError("format");
  return { ids: [...new Set<string>(ids)], nextPageToken: page.nextPageToken ?? null };
}

type Header = { name: string; value: string };

function headers(value: unknown): Header[] {
  if (!Array.isArray(value) || value.length > 100) throw new GoogleError("format");
  return value.map((item: unknown) => {
    const header = record(item);
    if (typeof header.name !== "string" || typeof header.value !== "string")
      throw new GoogleError("format");
    return { name: header.name.toLowerCase(), value: header.value };
  });
}

function oneHeader(items: Header[], name: string) {
  const found = items.filter((item) => item.name === name);
  return found.length === 1 ? found[0].value : null;
}

function senderAddress(value: string) {
  if (/[\r\n]/.test(value)) return null;
  const match = /^(?:([^<>\s]+@[^<>\s]+)|[^<>]*<\s*([^<>\s]+@[^<>\s]+)\s*>)$/.exec(value.trim());
  return (match?.[1] ?? match?.[2])?.toLowerCase() ?? null;
}

function authenticatedSender(items: Header[], address: string) {
  if (
    address.length > 254 ||
    !/^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(address)
  )
    return false;
  const domain = address.split("@")[1];
  const gmailResults = items.filter(
    (h) => h.name === "authentication-results" && /^mx\.google\.com\s*;/i.test(h.value.trim()),
  );
  if (gmailResults.length !== 1) return false;
  const result = gmailResults[0].value;
  // Check the receiving MX's result for this From domain. A pass for another identity is insufficient.
  const checks = result
    .toLowerCase()
    .split(";")
    .map((part) => part.trim());
  const dmarc = checks.find((part) => part.startsWith("dmarc="));
  if (dmarc) {
    const aligned = /\bheader\.from=([a-z\d.-]+)(?:\s|$)/.exec(dmarc)?.[1];
    return (
      /^dmarc=pass\b/.test(dmarc) &&
      !!aligned &&
      (domain === aligned || domain.endsWith("." + aligned))
    );
  }
  return checks.some(
    (check) =>
      /^dkim=pass\b/.test(check) &&
      /\bheader\.(?:i=[^@\s]*@|d=)([a-z\d.-]+)(?:\s|$)/.exec(check)?.[1] === domain,
  );
}

function admitted(value: unknown, id: string, filter: ReceiptFilter): EmailPayload | null {
  const message = record(value);
  if (message.id !== id) return null;
  const labelIds = message.labelIds ?? [];
  if (!Array.isArray(labelIds)) return null;
  if (labelIds.includes("SPAM") || labelIds.includes("TRASH")) return null;
  const receivedAt = typeof message.internalDate === "string" ? Number(message.internalDate) : NaN;
  if (
    !Number.isSafeInteger(receivedAt) ||
    receivedAt < filter.from ||
    receivedAt >= filter.through ||
    typeof message.sizeEstimate !== "number" ||
    !Number.isSafeInteger(message.sizeEstimate) ||
    message.sizeEstimate < 0 ||
    message.sizeEstimate > maxBodyBytes
  )
    return null;
  const items = headers(record(message.payload).headers);
  const from = oneHeader(items, "from");
  const subject = oneHeader(items, "subject");
  if (from === null || subject === null) return null;
  const address = senderAddress(from);
  const source = emailSources.find(
    (source) =>
      filter.sources.includes(source.id) &&
      source.subjects.some((allowed) => allowed === subject) &&
      (source.sender === null
        ? address === filter.mailbox && labelIds.includes("SENT")
        : address === source.sender),
  );
  if (!source) {
    if (
      !filter.sources.includes("receipts") ||
      !address ||
      address === filter.mailbox ||
      labelIds.includes("SENT") ||
      labelIds.includes("DRAFT") ||
      !generalSubject(subject) ||
      !authenticatedSender(items, address)
    )
      return null;
    return { gmailMessageId: id, from: address, subject, receivedAt };
  }
  // Persist canonical receipt headers, not caller-controlled display names or other headers.
  return { gmailMessageId: id, from: source.sender ?? filter.mailbox, subject, receivedAt };
}

function inlineBodies(value: unknown) {
  const result: { text?: string; html?: string } = {};
  let totalBytes = 0;
  let parts = 0;
  function visit(input: unknown, depth: number) {
    if (depth > 12 || ++parts > 100) throw new GoogleError("format");
    const part = record(input);
    const items = part.headers === undefined ? [] : headers(part.headers);
    if (
      (typeof part.filename === "string" && part.filename.length > 0) ||
      items.some(
        ({ name, value }) =>
          name === "content-disposition" && /^attachment\b/i.test(value.trimStart()),
      )
    )
      return;
    const kind =
      part.mimeType === "text/plain" ? "text" : part.mimeType === "text/html" ? "html" : null;
    if (kind && result[kind] === undefined && part.body !== undefined) {
      const body = record(part.body);
      if (typeof body.data === "string") {
        if (body.data.length > maxBodyBytes * 2 || !/^[a-z\d_-]*={0,2}$/i.test(body.data))
          throw new GoogleError("format");
        const bytes = Uint8Array.from(atob(body.data.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
          c.charCodeAt(0),
        );
        totalBytes += bytes.byteLength;
        if (totalBytes > maxBodyBytes) throw new GoogleError("format");
        const contentType = oneHeader(items, "content-type") ?? "";
        const charset = /charset\s*=\s*["']?([a-z\d_-]+)/i.exec(contentType)?.[1] ?? "utf-8";
        result[kind] = new TextDecoder(charset, { fatal: true }).decode(bytes);
      }
      return;
    }
    if (
      typeof part.mimeType === "string" &&
      part.mimeType.startsWith("multipart/") &&
      Array.isArray(part.parts)
    )
      for (const child of part.parts) visit(child, depth + 1);
  }
  visit(value, 0);
  return result;
}

export async function readReceipt(
  token: string,
  id: string,
  filter: ReceiptFilter,
): Promise<EmailPayload | null> {
  const url = new URL(`${api}/messages/${encodeURIComponent(id)}`);
  url.searchParams.set("format", "metadata");
  url.searchParams.set("fields", "id,internalDate,labelIds,sizeEstimate,payload(headers)");
  url.searchParams.append("metadataHeaders", "From");
  url.searchParams.append("metadataHeaders", "Subject");
  if (filter.sources.includes("receipts"))
    url.searchParams.append("metadataHeaders", "Authentication-Results");
  const metadata = await gmail(token, url);
  if (!metadata) return null;
  let email: EmailPayload | null;
  let size: unknown;
  try {
    const info = record(await json(metadata, 64 * 1024));
    email = admitted(info, id, filter);
    size = info.sizeEstimate;
  } catch (error) {
    if (error instanceof GoogleError && error.code === "format") return null;
    throw error;
  }
  if (!email) return null;

  // No body request occurs before sender, subject, date, size and selected-source admission.
  url.searchParams.delete("metadataHeaders");
  url.searchParams.set("format", "full");
  url.searchParams.set("fields", "id,internalDate,labelIds,sizeEstimate,payload");
  const full = await gmail(token, url);
  if (!full) return null;
  try {
    const message = record(await json(full, 768 * 1024));
    const checked = admitted(message, id, filter);
    if (
      !checked ||
      checked.from !== email.from ||
      checked.subject !== email.subject ||
      checked.receivedAt !== email.receivedAt ||
      message.sizeEstimate !== size
    )
      return null;
    return { ...email, ...inlineBodies(message.payload) };
  } catch (error) {
    if (!(error instanceof GoogleError) || error.code === "format") return email;
    throw error;
  }
}
