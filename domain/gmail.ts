import { receiptSubject } from "./receipt";
import { appleSubjects } from "./apple";
import { bcaSubjects } from "./bca";
import { grabSubject } from "./grab";
import { klikbcaSubjects } from "./klikbca";

export const emailSources = [
  { id: "bca", label: "BCA", sender: "bca@bca.co.id", subjects: bcaSubjects },
  {
    id: "klikbca",
    label: "KlikBCA debit card",
    sender: "pasporbca@klikbca.com",
    subjects: klikbcaSubjects,
  },
  {
    id: "grab",
    label: "Grab rides and tips",
    sender: "no-reply@grab.com",
    subjects: [grabSubject],
  },
  {
    id: "apple",
    label: "Apple receipts you forward from this Gmail address",
    sender: null,
    subjects: appleSubjects,
  },
] as const;

export const allSourceIds = [...emailSources.map((source) => source.id), "receipts" as const];
export type EmailSourceId = (typeof allSourceIds)[number];

// An exact specialist subject must never bypass its sender or forwarded-mail checks.
export function generalSubject(subject: string) {
  return (
    receiptSubject(subject) &&
    !emailSources.some((source) =>
      source.subjects.some((allowed) => allowed.toLowerCase() === subject.trim().toLowerCase()),
    )
  );
}
export type GmailSettings = { sources: EmailSourceId[]; days: 30 | 90 | 365 };
export type GmailDisconnectResult = { disconnected: true; revoked: boolean };
export type GmailStatus = {
  configured: boolean;
  connection: null | {
    receiptAi?: { revision: string; enabled: boolean; available: boolean };
    emailAddress: string;
    sources: EmailSourceId[];
    days: GmailSettings["days"];
    lastImportedAt: number | null;
    status: "idle" | "importing" | "error";
    error: string | null;
  };
};

function isEmailSourceId(value: unknown): value is EmailSourceId {
  return typeof value === "string" && allSourceIds.some((id) => id === value);
}

export function readGmailSettings(value: unknown): GmailSettings | null {
  if (typeof value !== "object" || value === null || !("sources" in value) || !("days" in value))
    return null;
  if (Object.keys(value).some((key) => key !== "sources" && key !== "days")) return null;
  const { sources, days } = value;
  if (
    !Array.isArray(sources) ||
    sources.length === 0 ||
    sources.length > allSourceIds.length ||
    !sources.every(isEmailSourceId) ||
    new Set(sources).size !== sources.length ||
    (days !== 30 && days !== 90 && days !== 365)
  )
    return null;
  return { sources, days };
}
